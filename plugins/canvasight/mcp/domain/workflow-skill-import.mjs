import { createHash } from "node:crypto";

const sourceFields = ["title", "description", "acceptance", "dependsOn"];
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

function requestId(kind, key) {
  return `skill-import-${kind}-${createHash("sha256").update(key).digest("hex")}`;
}

// Mutate a private copy so unresolved references and three-way conflicts never leave a half-imported batch.
export function syncSkillTickets(workflow, input, { addCard, editCard, updateWorkflow, WorkflowError }) {
  const invalid = message => new WorkflowError(400, message, "invalid_workflow_input");
  const conflict = (message, details) => new WorkflowError(409, message, "workflow_skill_source_conflict", details);
  function text(value, field) {
    if (typeof value !== "string" || !value.trim()) throw invalid(`Provide a nonempty ${field}.`);
    return value.trim();
  }
  function sourcePath(value) {
    const path = text(value, "Ticket source path");
    if (!/\.md$/i.test(path) || /[\\:\x00-\x1f]/u.test(path) ||
        path.split("/").some(part => !part || part === "." || part === "..")) {
      throw invalid("Use a normalized, project-relative Markdown path for each Ticket.");
    }
    return path;
  }
  if (!Array.isArray(input.items) || !input.items.length) throw invalid("Provide at least one source Ticket.");
  const next = structuredClone(workflow);
  const spec = next.specs?.find(({ id }) => id === input.specId);
  if (!spec) throw new WorkflowError(404, "Spec was not found in this project.", "workflow_spec_not_found");
  const defaultIssue = input.defaultIssueId;
  if (defaultIssue !== undefined && !next.issues.some(issue => issue.id === defaultIssue)) {
    throw invalid("The default Issue must exist in this project.");
  }
  function issueForNewTicket(item) {
    if (item.issueId !== undefined) return text(item.issueId, "Issue ID");
    if (defaultIssue) return defaultIssue;
    if (next.issues.some(issue => issue.id === spec.parentId)) return spec.parentId;
    const existing = next.issues.find(issue => issue.skillSourceSpecId === spec.id);
    if (existing) return existing.id;
    const made = addCard(next, { kind: "issue", parentId: spec.parentId, title: spec.title,
      description: spec.title, requestId: requestId("issue", spec.id) });
    if (!made) throw conflict("The previously created Issue is missing. Specify a parent Issue.");
    const issue = next.issues.at(-1);
    issue.skillSourceSpecId = spec.id;
    return issue.id;
  }

  const byPath = new Map();
  const byId = new Map(next.tickets.map(ticket => [ticket.id, ticket]));
  for (const ticket of next.tickets) {
    const path = ticket.skillSource?.path ?? ticket.specBinding?.path;
    if (!path) continue;
    if (byPath.has(path)) throw conflict("Two existing Tickets claim the same source path.", { path });
    byPath.set(path, ticket);
  }
  const claimedPaths = new Set();
  const claimedIds = new Set();
  const plan = input.items.map(item => {
    const path = sourcePath(item?.path);
    if (claimedPaths.has(path)) throw invalid(`Duplicate Ticket source path: ${path}.`);
    claimedPaths.add(path);
    const fields = { title: text(item.title, "Ticket title"), description: text(item.description, "Ticket description"),
      acceptance: text(item.acceptance, "Ticket acceptance") };
    if (!Array.isArray(item.dependsOn)) throw invalid("Ticket prerequisites must be a list of source paths or Ticket IDs.");
    let ticket = byPath.get(path);
    if (item.ticketId !== undefined) {
      const explicit = byId.get(text(item.ticketId, "Ticket ID"));
      if (!explicit) throw invalid("The explicitly referenced Ticket does not exist in this project.");
      if (ticket && ticket.id !== explicit.id) throw conflict("The source path already belongs to another Ticket.", { path });
      ticket = explicit;
    }
    const isNew = !ticket;
    if (isNew) {
      const made = addCard(next, { kind: "ticket", ...fields, parentId: issueForNewTicket(item),
        dependsOn: [], requestId: requestId("ticket", path) });
      if (!made) throw conflict("The previously imported Ticket is missing. Restore its card.", { path });
      ticket = next.tickets.at(-1);
      byId.set(ticket.id, ticket);
    } else {
      const priorPath = ticket.skillSource?.path ?? ticket.specBinding?.path;
      if ((priorPath && priorPath !== path) || (ticket.specBinding && ticket.specBinding.specId !== spec.id)) {
        throw conflict("The Ticket is bound to a different source or Spec.", { ticketId: ticket.id, path });
      }
      if (item.issueId !== undefined && item.issueId !== ticket.issueId) {
        throw conflict("The Ticket belongs to a different Issue.", { ticketId: ticket.id, path });
      }
      if (!priorPath && fields.title !== ticket.title && item.issueId === undefined) {
        throw conflict("Confirm the parent Issue to adopt a Ticket whose title differs.", { ticketId: ticket.id, path });
      }
    }
    if (claimedIds.has(ticket.id)) throw invalid("Multiple source paths refer to the same Ticket in this batch.");
    claimedIds.add(ticket.id);
    byPath.set(path, ticket);
    return { ticket, path, fields, dependencyRefs: item.dependsOn, isNew };
  });

  let changed = false;
  for (const entry of plan) {
    const { fields, ticket, path } = entry;
    fields.dependsOn = entry.dependencyRefs.map(ref => {
      const raw = text(ref, "Ticket prerequisite");
      const prerequisite = raw.startsWith("workflow-ticket-") ? byId.get(raw) : byPath.get(sourcePath(raw));
      if (!prerequisite) throw invalid(`Unknown prerequisite: ${raw}.`);
      return prerequisite.id;
    }).sort();
    if (new Set(fields.dependsOn).size !== fields.dependsOn.length || fields.dependsOn.includes(ticket.id)) {
      throw invalid("A Ticket cannot depend on itself or repeat a prerequisite.");
    }
    const previous = ticket.skillSource?.base;
    const current = { title: ticket.title, description: ticket.description, acceptance: ticket.acceptance,
      dependsOn: [...ticket.dependsOn].sort() };
    // Adoption links existing business text as-is. Require agreement on execution order before binding it.
    if (!entry.isNew && !previous && !same(current.dependsOn, fields.dependsOn)) {
      throw conflict("The adopted Ticket has different prerequisites. Reconcile them before importing.", { ticketId: ticket.id, path });
    }
    const edits = {};
    // Keep both sides of an initial adoption when the card and source already use different wording.
    // The next source-only change then has a real card baseline for conflict detection.
    const adopted = { ...ticket.skillSource?.adopted };
    if (!entry.isNew && !previous) {
      for (const field of sourceFields) {
        if (!same(current[field], fields[field])) adopted[field] = current[field];
      }
    }
    if (entry.isNew) edits.dependsOn = fields.dependsOn;
    if (previous) {
      for (const field of sourceFields) {
        if (same(previous[field], fields[field])) continue;
        if (!same(current[field], fields[field]) && !same(current[field], adopted[field] ?? previous[field])) {
          throw conflict("The Ticket and source file changed the same field. Reconcile the two versions.",
            { ticketId: ticket.id, path, field });
        }
        if (!same(current[field], fields[field])) edits[field] = fields[field];
        delete adopted[field];
      }
    }
    entry.edits = edits;
    if (!ticket.specBinding) {
      updateWorkflow(next, { action: "bind-spec", ticketId: ticket.id, specId: spec.id, version: spec.version, path });
    } else if (!ticket.specBinding.path) {
      // Adding provenance to an existing pin must not acknowledge a newer revision.
      ticket.specBinding.path = path;
      changed = true;
    }
    if (!previous || !same(previous, fields)) {
      ticket.skillSource = { path, base: fields, ...(Object.keys(adopted).length && { adopted }) };
      changed = true;
    }
  }

  // Clear replaced edges first so a valid edge reversal is independent of source file order.
  for (const { ticket, edits } of plan) {
    if (edits.dependsOn && ticket.dependsOn.length) {
      editCard(next, { kind: "ticket", cardId: ticket.id, base: { dependsOn: ticket.dependsOn }, changes: { dependsOn: [] } });
    }
  }
  for (const { ticket, edits } of plan) {
    const keys = Object.keys(edits);
    if (!keys.length) continue;
    const base = Object.fromEntries(keys.map(key => [key, ticket[key]]));
    changed = editCard(next, { kind: "ticket", cardId: ticket.id, base, changes: edits }) || changed;
  }
  if (changed) Object.assign(workflow, next);
  return changed;
}
