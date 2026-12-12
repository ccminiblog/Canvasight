import crypto from "node:crypto";

export class WorkflowError extends Error {
  constructor(statusCode, message, code, details) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const ticketIdPrefix = "workflow-ticket-";
const draftIdPrefix = "workflow-draft-";
const projectCardId = "workflow-project-root";
const newId = (kind) => `workflow-${kind}-${crypto.randomUUID()}`;
const badInput = (message) => new WorkflowError(400, message, "invalid_workflow_input");
const conflict = (message, code, details) => new WorkflowError(409, message, code, details);

function requiredText(value, name) {
  if (typeof value !== "string" || !value.trim()) throw badInput(`${name} must be a nonempty string.`);
  return value.trim();
}

function optionalText(value = "", name) {
  if (typeof value !== "string") throw badInput(`${name} must be text.`);
  return value.trim();
}

function nonemptyList(value, name) {
  if (!Array.isArray(value) || !value.length) throw badInput(`${name} must contain at least one item.`);
  return value;
}

function cardDescription(value, name) {
  return {
    title: requiredText(value?.title, `${name}.title`),
    description: requiredText(value?.description, `${name}.description`)
  };
}

function normalizedDependencies(dependsOn = [], name) {
  if (!Array.isArray(dependsOn)) throw badInput(`${name}.dependsOn must be an array of Ticket keys or IDs.`);
  const dependencies = dependsOn.map((id) => requiredText(id, `${name} dependency`));
  if (new Set(dependencies).size !== dependencies.length) throw badInput(`${name} contains a duplicate dependency.`);
  return dependencies;
}

function normalizedTicket(ticket) {
  const key = requiredText(ticket?.key, "ticket.key");
  if (key.startsWith(ticketIdPrefix)) throw badInput(`Ticket key ${key} is reserved.`);
  return {
    key,
    ...cardDescription(ticket, `Ticket ${key}`),
    acceptance: requiredText(ticket?.acceptance, `Ticket ${key}.acceptance`),
    dependsOn: normalizedDependencies(ticket?.dependsOn ?? [], `Ticket ${key}`)
  };
}

function normalizeFeatureDraft(feature, existing) {
  const draft = {
    ...cardDescription(feature, "feature"),
    issues: nonemptyList(feature?.issues, "feature.issues").map((issue) => ({
      ...cardDescription(issue, "issue"),
      tickets: nonemptyList(issue?.tickets, "issue.tickets").map(normalizedTicket)
    }))
  };
  const byKey = new Map();
  for (const ticket of draft.issues.flatMap((issue) => issue.tickets)) {
    if (byKey.has(ticket.key)) throw badInput(`Duplicate Ticket key: ${ticket.key}.`);
    byKey.set(ticket.key, ticket);
  }
  const existingIds = new Set(existing.tickets.map((ticket) => ticket.id));
  const dependents = new Map([...byKey.keys()].map((key) => [key, []]));
  const waiting = new Map();
  for (const [key, ticket] of byKey) {
    let draftDependencies = 0;
    for (const dependency of ticket.dependsOn) {
      if (dependency === key) throw badInput(`Ticket ${key} cannot depend on itself.`);
      if (byKey.has(dependency)) {
        dependents.get(dependency).push(key);
        draftDependencies += 1;
      } else if (!existingIds.has(dependency)) {
        throw badInput(`Ticket ${key} references unknown prerequisite ${dependency}.`);
      }
    }
    waiting.set(key, draftDependencies);
  }
  const ready = [...waiting.keys()].filter((key) => waiting.get(key) === 0);
  for (let index = 0; index < ready.length; index += 1) {
    for (const dependent of dependents.get(ready[index])) {
      const remaining = waiting.get(dependent) - 1;
      waiting.set(dependent, remaining);
      if (remaining === 0) ready.push(dependent);
    }
  }
  if (ready.length !== byKey.size) throw badInput("Ticket dependencies contain a cycle.");
  return draft;
}

export function workflowSnapshot(workflow) {
  const { features, issues, tickets, notes = [], assets = [], groups = [], project, draft, revision } = workflow;
  return { features, issues, tickets, notes, assets, groups, revision, ...(project ? { project } : {}), ...(draft ? { draft } : {}) };
}

function workflowCardIds(workflow) {
  return new Set([workflow.features, workflow.issues, workflow.tickets, workflow.notes ?? [], workflow.assets ?? []]
    .flatMap(cards => cards.map(({ id }) => id)));
}

function isAssetParent(workflow, id) {
  return id === projectCardId || [workflow.features, workflow.issues, workflow.tickets, workflow.notes ?? []].some(cards => cards.some(card => card.id === id));
}

function receiptFor(workflow, input, data) {
  const requestId = requiredText(input.requestId, "requestId");
  if (requestId.startsWith(draftIdPrefix)) throw badInput("Use a separate requestId for this action.");
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify({ action: input.action, ...data })).digest("hex");
  const previous = workflow.receipts.find(item => item.requestId === requestId);
  if (previous && previous.fingerprint !== fingerprint) {
    throw conflict("This request was already used with different content.", "workflow_request_reused");
  }
  return previous ? null : { requestId, fingerprint };
}

// These attachments are normalized and verified against the project directory by the daemon.
function addAssets(workflow, input) {
  const parentId = input.parentId === undefined ? projectCardId : requiredText(input.parentId, "Asset parentId");
  const attachments = nonemptyList(input.attachments, "attachments");
  const receipt = receiptFor(workflow, input, { parentId, attachments: attachments.map(({ id, relativePath }) => ({ id, relativePath })) });
  if (!receipt) return false;
  if (!isAssetParent(workflow, parentId)) throw badInput("The Asset parent is not in this project.");
  const assets = workflow.assets ??= [];
  assets.push(...attachments.map(attachment => ({ id: newId("asset"), parentId, attachment })));
  workflow.receipts.push(receipt);
  return true;
}

function changeAsset(workflow, input) {
  const assets = workflow.assets ?? [];
  const assetId = requiredText(input.assetId, "assetId");
  const index = assets.findIndex(({ id }) => id === assetId);
  if (index < 0) throw new WorkflowError(404, "Canvasight asset not found in this project.", "workflow_asset_not_found");
  if (input.action === "replace-asset") {
    if (assets[index].attachment.id === input.attachment.id && assets[index].attachment.relativePath === input.attachment.relativePath) return false;
    assets[index] = { ...assets[index], attachment: input.attachment };
    return true;
  }
  assets.splice(index, 1);
  releaseGroups(workflow, new Set([assetId]));
  return true;
}

function setAssets(workflow, input) {
  if (!Array.isArray(input.base) || !Array.isArray(input.assets)) throw badInput("Provide the previous and next assets.");
  const current = workflow.assets ?? [];
  const normalize = assets => assets.map(asset => ({
    id: requiredText(asset?.id, "assetId"),
    parentId: requiredText(asset?.parentId, "Asset parentId"),
    attachment: asset?.attachment
  }));
  const serialized = (list) => JSON.stringify(list.map(({ id, parentId, attachment }) => [id, parentId, attachment?.id, attachment?.relativePath]));
  const next = normalize(input.assets);
  const base = normalize(input.base);
  const groupChange = input.groups !== undefined || input.baseGroups !== undefined;
  const groups = groupChange ? normalizeGroups(input.groups) : workflow.groups ?? [];
  const currentGroups = JSON.stringify(workflow.groups ?? []);
  const nextGroups = JSON.stringify(groups);
  if (serialized(current) === serialized(next) && currentGroups === nextGroups) return false;
  if (serialized(current) !== serialized(base) || (groupChange && currentGroups !== JSON.stringify(normalizeGroups(input.baseGroups)))) {
    throw conflict("Assets or groups changed in another window. Reload before undoing or redoing this change.", "workflow_assets_changed");
  }
  const nextIds = new Set();
  for (const asset of next) {
    if (!asset.id.startsWith("workflow-asset-") || nextIds.has(asset.id)) throw badInput("Asset IDs must be unique workflow IDs.");
    if (!isAssetParent(workflow, asset.parentId)) throw badInput("The Asset parent is not in this project.");
    nextIds.add(asset.id);
  }
  const removedIds = new Set(current.filter(({ id }) => !nextIds.has(id)).map(({ id }) => id));
  if (groups.some(({ memberIds }) => memberIds.some(id => removedIds.has(id)))) {
    throw conflict("Ungroup the affected assets before removing them.", "workflow_asset_group_conflict");
  }
  validateGroups({ ...workflow, assets: next }, groups);
  workflow.assets = next;
  if (groupChange) workflow.groups = groups;
  return true;
}

function groupMemberIds(value) {
  const ids = nonemptyList(value, "Group members").map(id => requiredText(id, "Member ID"));
  if (ids.length < 2 || new Set(ids).size !== ids.length) throw badInput("A group needs at least two distinct cards.");
  return ids;
}

function validateGroups(workflow, groups) {
  const available = workflowCardIds(workflow);
  const memberIds = new Set();
  const groupIds = new Set();
  for (const group of groups) {
    if (!group.id.startsWith("workflow-group-") || groupIds.has(group.id)) throw badInput("Group IDs must be unique workflow IDs.");
    groupIds.add(group.id);
    for (const id of group.memberIds) {
      if (!available.has(id)) throw badInput("A group may contain only cards from this project, excluding the project root.");
      if (memberIds.has(id)) throw conflict("Each card can belong to only one group.", "workflow_group_membership_conflict");
      memberIds.add(id);
    }
  }
}

function groupsWithout(groups, ids) {
  let changed = false;
  const next = groups.flatMap(group => {
    if (ids.has(group.id)) {
      changed = true;
      return [];
    }
    const memberIds = group.memberIds.filter(id => !ids.has(id));
    if (memberIds.length === group.memberIds.length) return [group];
    changed = true;
    return memberIds.length >= 2 ? [{ ...group, memberIds }] : [];
  });
  return changed ? next : groups;
}

function releaseGroups(workflow, ids) {
  const groups = workflow.groups ?? [];
  const next = groupsWithout(groups, ids);
  if (next === groups) return false;
  workflow.groups = next;
  return true;
}

function groupCards(workflow, input) {
  const memberIds = groupMemberIds(input.memberIds);
  const title = requiredText(input.title ?? "Group", "Group title");
  const receipt = receiptFor(workflow, input, { title, memberIds });
  if (!receipt) return false;
  const group = { id: newId("group"), title, description: "", memberIds };
  const groups = [...groupsWithout(workflow.groups ?? [], new Set(memberIds)), group];
  validateGroups(workflow, groups);
  workflow.groups = groups;
  workflow.receipts.push(receipt);
  return true;
}

function editGroup(workflow, input) {
  const id = requiredText(input.groupId, "groupId");
  const group = (workflow.groups ?? []).find(group => group.id === id);
  if (!group) throw new WorkflowError(404, "Canvasight group not found in this project.", "workflow_group_not_found");
  const title = input.title === undefined ? group.title : requiredText(input.title, "Group title");
  const description = input.description === undefined ? group.description : optionalText(input.description, "Group description");
  if (title === group.title && description === group.description) return false;
  Object.assign(group, { title, description });
  return true;
}

function normalizeGroups(groups) {
  if (!Array.isArray(groups)) throw badInput("Provide the previous and next groups.");
  return groups.map(group => ({
    id: requiredText(group?.id, "groupId"),
    title: requiredText(group?.title, "Group title"),
    description: optionalText(group?.description, "Group description"),
    memberIds: groupMemberIds(group?.memberIds)
  }));
}

function setGroups(workflow, input) {
  const current = JSON.stringify(workflow.groups ?? []);
  const base = JSON.stringify(normalizeGroups(input.base));
  const groups = normalizeGroups(input.groups);
  if (current === JSON.stringify(groups)) return false;
  if (current !== base) throw conflict("Groups changed in another window. Reload before undoing or redoing this change.", "workflow_groups_changed");
  validateGroups(workflow, groups);
  workflow.groups = groups;
  return true;
}

function commitFeature(workflow, input) {
  const requestId = requiredText(input.requestId, "requestId");
  const draft = normalizeFeatureDraft(input.feature, workflow);
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify(draft)).digest("hex");
  const receipt = workflow.receipts.find((item) => item.requestId === requestId);
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) throw conflict("This draft was already committed with different content.", "workflow_request_reused");
    return false;
  }
  if ((workflow.draft || requestId.startsWith(draftIdPrefix)) && workflow.draft?.requestId !== requestId) {
    throw conflict("A different feature draft is waiting for review. Reload it before confirming.", "workflow_draft_changed");
  }

  const feature = { id: newId("feature"), title: draft.title, description: draft.description };
  const ticketIds = new Map(draft.issues.flatMap((issue) => issue.tickets.map(({ key }) => [key, newId("ticket")])));
  workflow.features.push(feature);
  for (const { tickets, ...issueData } of draft.issues) {
    const issue = { id: newId("issue"), featureId: feature.id, ...issueData };
    workflow.issues.push(issue);
    for (const { key, dependsOn, ...ticket } of tickets) {
      workflow.tickets.push({
        id: ticketIds.get(key),
        issueId: issue.id,
        ...ticket,
        dependsOn: dependsOn.map((dependency) => ticketIds.get(dependency) ?? dependency),
        status: "todo"
      });
    }
  }
  workflow.receipts.push({ requestId, fingerprint });
  delete workflow.draft;
  return true;
}

function addCard(workflow, input) {
  const requestId = requiredText(input.requestId, "requestId");
  if (requestId.startsWith(draftIdPrefix)) throw badInput("Use a separate requestId to create a card.");
  const { kind } = input;
  if (input.inline !== undefined && typeof input.inline !== "boolean") throw badInput("inline must be a boolean.");
  const inline = input.inline === true;
  const clearableText = inline ? optionalText : requiredText;
  const card = { title: requiredText(input.title, `${kind}.title`), description: clearableText(input.description, `${kind}.description`) };
  let collection;
  if (kind !== "ticket" && (input.acceptance !== undefined || input.dependsOn !== undefined)) {
    throw badInput("Acceptance and prerequisites apply to Ticket cards.");
  }
  switch (kind) {
    case "feature":
      if (input.parentId !== undefined) throw badInput("A Feature belongs directly to the project.");
      collection = workflow.features;
      break;
    case "issue": {
      const featureId = requiredText(input.parentId, "Feature parentId");
      if (!workflow.features.some(({ id }) => id === featureId)) throw badInput("The Feature is not in this project.");
      card.featureId = featureId;
      collection = workflow.issues;
      break;
    }
    case "ticket": {
      const issueId = requiredText(input.parentId, "Issue parentId");
      if (!workflow.issues.some(({ id }) => id === issueId)) throw badInput("The Issue is not in this project.");
      card.issueId = issueId;
      card.acceptance = clearableText(input.acceptance, "Ticket acceptance");
      card.dependsOn = normalizedDependencies(input.dependsOn, "Ticket");
      // An existing Ticket cannot reference the new card yet, so adding a leaf cannot form a cycle.
      const ticketIds = new Set(workflow.tickets.map(({ id }) => id));
      const missing = card.dependsOn.find((id) => !ticketIds.has(id));
      if (missing !== undefined) throw badInput(`Unknown prerequisite ${missing}.`);
      card.status = "todo";
      collection = workflow.tickets;
      break;
    }
    case "note": {
      const parentId = requiredText(input.parentId, "Note parentId");
      if (parentId !== projectCardId && ![workflow.features, workflow.issues, workflow.tickets].some(
        (cards) => cards.some(({ id }) => id === parentId)
      )) {
        throw badInput("The Note parent is not in this project's workflow tree.");
      }
      card.parentId = parentId;
      collection = workflow.notes ??= [];
      break;
    }
    default:
      throw badInput("Unsupported Canvasight card kind.");
  }

  const fingerprint = crypto.createHash("sha256").update(JSON.stringify({ action: "add-card", kind, card, ...(inline ? { inline } : {}) })).digest("hex");
  const receipt = workflow.receipts.find((item) => item.requestId === requestId);
  if (receipt) {
    if (receipt.fingerprint !== fingerprint) throw conflict("This request was already used with different content.", "workflow_request_reused");
    return false;
  }
  const id = newId(kind);
  collection.push({ id, ...card });
  workflow.receipts.push({ requestId, fingerprint, ...(inline ? { inlineCard: { id, kind } } : {}) });
  return true;
}

function cardCollection(workflow, kind) {
  switch (kind) {
    case "feature": return workflow.features;
    case "issue": return workflow.issues;
    case "ticket": return workflow.tickets;
    case "note": return workflow.notes ??= [];
    default: return null;
  }
}

function changeInlineCardPresence(workflow, input) {
  const cardId = requiredText(input.cardId, "cardId");
  const { kind } = input;
  const cards = cardCollection(workflow, kind);
  if (!cards || !workflow.receipts.some(({ inlineCard }) => inlineCard?.id === cardId && inlineCard.kind === kind)) {
    throw new WorkflowError(404, "This card was not created on the Canvasight project tree.", "workflow_card_not_found");
  }
  const index = cards.findIndex(({ id }) => id === cardId);
  const removed = workflow.undoneCards ??= [];
  const removedIndex = removed.findIndex(({ card }) => card.id === cardId);

  if (input.action === "undo-add-card") {
    if (index < 0 && removedIndex >= 0) return false;
    const card = cards[index];
    if (!card) throw new WorkflowError(404, "Canvasight card could not be found.", "workflow_card_not_found");
    const draftTickets = workflow.draft?.feature.issues.flatMap(({ tickets }) => tickets) ?? [];
    if ((kind === "ticket" && card.status !== "todo") ||
        workflow.issues.some(({ featureId }) => featureId === cardId) ||
        workflow.tickets.some(({ issueId, dependsOn }) => issueId === cardId || dependsOn.includes(cardId)) ||
        draftTickets.some(({ dependsOn }) => dependsOn.includes(cardId)) ||
        (workflow.notes ?? []).some(({ parentId }) => parentId === cardId) ||
        (workflow.assets ?? []).some(({ parentId }) => parentId === cardId) ||
        (workflow.groups ?? []).some(({ memberIds }) => memberIds.includes(cardId))) {
      throw conflict("Undo the child cards or remove their references before undoing this card.", "workflow_card_undo_conflict");
    }
    removed.push({ index, card });
    cards.splice(index, 1);
    return true;
  }

  if (index >= 0) return false;
  if (removedIndex < 0) throw new WorkflowError(404, "Canvasight card could not be restored.", "workflow_card_not_found");
  const entry = removed[removedIndex];
  const { featureId, issueId, parentId, dependsOn = [] } = entry.card;
  const hasCard = (list, id) => list.some(card => card.id === id);
  if ((featureId && !hasCard(workflow.features, featureId)) ||
      (issueId && !hasCard(workflow.issues, issueId)) ||
      (parentId && parentId !== projectCardId && ![workflow.features, workflow.issues, workflow.tickets].some(list => hasCard(list, parentId))) ||
      dependsOn.some(dependency => !hasCard(workflow.tickets, dependency))) {
    throw conflict("Restore this card's parent and prerequisites before redoing it.", "workflow_card_redo_conflict");
  }
  cards.splice(entry.index, 0, entry.card);
  removed.splice(removedIndex, 1);
  return true;
}

function editCard(workflow, input) {
  const { kind, base, changes } = input;
  const cardId = requiredText(input.cardId, "cardId");
  const collection = cardCollection(workflow, kind);
  if (kind !== "project" && !collection) throw badInput("Unsupported Canvasight card kind.");

  const allowed = kind === "ticket" ? ["title", "description", "acceptance", "dependsOn"] : ["title", "description"];
  for (const values of [base, changes]) {
    if (!values || typeof values !== "object" || Array.isArray(values) ||
        Object.entries(values).some(([field, value]) => !allowed.includes(field) ||
          (field === "dependsOn" ? !Array.isArray(value) || value.some(id => typeof id !== "string") : typeof value !== "string"))) {
      throw badInput(`Card edits may only contain these fields: ${allowed.join(", ")}. Prerequisites must be an array of Ticket IDs.`);
    }
  }
  const fields = Object.keys(changes);
  if (!fields.length || fields.some((field) => !Object.hasOwn(base, field))) {
    throw badInput("Provide the previous value for every edited card field.");
  }
  const next = { ...changes };
  if (Object.hasOwn(next, "title")) next.title = requiredText(next.title, "Card title");
  if (Object.hasOwn(next, "acceptance")) next.acceptance = optionalText(next.acceptance, "Ticket acceptance");
  if (Object.hasOwn(next, "dependsOn")) next.dependsOn = normalizedDependencies(next.dependsOn, "Ticket");
  const card = kind === "project" && cardId === projectCardId
    ? workflow.project ?? {}
    : collection?.find(({ id }) => id === cardId);
  if (!card) throw new WorkflowError(404, "Canvasight card not found in this project.", "workflow_card_not_found");

  // The client supplies its visible default project title until an override exists.
  const current = kind === "project" ? { title: base.title, description: "", ...card } : card;
  const matches = (field, value) => field === "dependsOn"
    ? current.dependsOn.length === value.length && current.dependsOn.every((dep, index) => dep === value[index])
    : current[field] === value;
  const changed = fields.filter((field) => !matches(field, next[field]));
  const stale = changed.filter((field) => !matches(field, base[field]));
  if (stale.length) {
    throw conflict("This card changed while you were editing it. Reload its current values before saving.", "workflow_card_changed", { fields: stale });
  }
  if (!changed.length) return false;
  if (changed.includes("acceptance") || changed.includes("dependsOn")) verifyStatus(card, "todo");
  if (changed.includes("dependsOn")) validateTicketDependencies(workflow, cardId, next.dependsOn);
  Object.assign(card, next);
  if (kind === "project") workflow.project = card;
  return true;
}

function validateTicketDependencies(workflow, cardId, prerequisites) {
  const byId = new Map(workflow.tickets.map(ticket => [ticket.id, ticket]));
  const waiting = prerequisites.slice();
  const seen = new Set();
  while (waiting.length) {
    const id = waiting.pop();
    if (id === cardId) throw badInput("Ticket prerequisites cannot create a cycle.");
    if (seen.has(id)) continue;
    const prerequisite = byId.get(id);
    if (!prerequisite) throw badInput(`Unknown prerequisite ${id}.`);
    seen.add(id);
    waiting.push(...prerequisite.dependsOn);
  }
}

function workflowTicket(workflow, id) {
  const ticket = workflow.tickets.find((candidate) => candidate.id === id);
  if (!ticket) throw new WorkflowError(404, "Canvasight Ticket not found in this project.", "workflow_ticket_not_found");
  return ticket;
}

function verifyStatus(ticket, requiredStatus) {
  if (ticket.status !== requiredStatus) {
    throw conflict(`Ticket ${ticket.title} is ${ticket.status}. Expected ${requiredStatus}.`, "workflow_ticket_state_conflict");
  }
}

export function updateWorkflow(workflow, input) {
  switch (input?.action) {
    case "stage": {
      const feature = normalizeFeatureDraft(input.feature, workflow);
      if (workflow.draft) {
        if (JSON.stringify(workflow.draft.feature) === JSON.stringify(feature)) return false;
        throw conflict("A feature draft is already waiting for review. Confirm or discard it before creating another.", "workflow_draft_pending");
      }
      workflow.draft = { requestId: newId("draft"), feature };
      return true;
    }
    case "discard": {
      const requestId = requiredText(input.requestId, "requestId");
      if (!workflow.draft) return false;
      if (workflow.draft.requestId !== requestId) throw conflict("The feature draft changed. Reload before discarding it.", "workflow_draft_changed");
      delete workflow.draft;
      return true;
    }
    case "commit":
      return commitFeature(workflow, input);
    case "add-card":
      return addCard(workflow, input);
    case "add-assets":
      return addAssets(workflow, input);
    case "replace-asset":
    case "remove-asset":
      return changeAsset(workflow, input);
    case "set-assets":
      return setAssets(workflow, input);
    case "group-cards":
      return groupCards(workflow, input);
    case "ungroup-cards":
      return releaseGroups(workflow, new Set(nonemptyList(input.ids, "Group or member IDs").map(id => requiredText(id, "Group or member ID"))));
    case "edit-group":
      return editGroup(workflow, input);
    case "set-groups":
      return setGroups(workflow, input);
    case "undo-add-card":
    case "redo-add-card":
      return changeInlineCardPresence(workflow, input);
    case "edit-card":
      return editCard(workflow, input);
    case "submit": {
      const ticket = workflowTicket(workflow, requiredText(input.ticketId, "ticketId"));
      verifyStatus(ticket, "in_progress");
      ticket.evidence = requiredText(input.evidence, "evidence");
      ticket.reviewVersion = (ticket.reviewVersion ?? 0) + 1;
      ticket.status = "in_review";
      return true;
    }
    case "accept":
    case "return": {
      const ticket = workflowTicket(workflow, requiredText(input.ticketId, "ticketId"));
      verifyStatus(ticket, "in_review");
      if (!Number.isSafeInteger(input.reviewVersion) || input.reviewVersion !== ticket.reviewVersion) {
        throw conflict("The Ticket review changed. Reload its current evidence before deciding.", "workflow_review_changed");
      }
      ticket.status = input.action === "accept" ? "accepted" : "in_progress";
      return true;
    }
    default:
      throw badInput("Unsupported Canvasight workflow action.");
  }
}

export function workflowRunTicketId(input) {
  if (Object.hasOwn(input ?? {}, "workflowTicketId")) return requiredText(input.workflowTicketId, "workflowTicketId");
  if (Array.isArray(input?.nodeIds) && input.nodeIds.some((id) => typeof id === "string" && id.startsWith(ticketIdPrefix))) {
    throw badInput("Start a workflow Ticket through its gated Run entry.");
  }
  return null;
}

export function prepareWorkflowTicket(workflow, id, language) {
  const ticket = workflowTicket(workflow, id);
  verifyStatus(ticket, "todo");
  const byId = new Map(workflow.tickets.map((item) => [item.id, item]));
  const blockers = ticket.dependsOn
    .filter((dependency) => byId.get(dependency)?.status !== "accepted")
    .map((dependency) => ({ id: dependency, title: byId.get(dependency)?.title ?? dependency }));
  if (blockers.length) {
    throw conflict(`Unaccepted prerequisites: ${blockers.map(({ title }) => title).join(", ")}.`, "workflow_ticket_blocked", { blockers });
  }
  if (!ticket.acceptance?.trim()) {
    throw conflict("Add acceptance criteria before starting this Ticket.", "workflow_acceptance_required");
  }
  const issue = workflow.issues.find((item) => item.id === ticket.issueId);
  const feature = issue && workflow.features.find((item) => item.id === issue.featureId);
  if (!feature) throw new WorkflowError(500, "Canvasight Ticket has no valid feature lineage.", "invalid_workflow_store");
  const headings = language === "en"
    ? { scope: "Implement this Ticket only. Report verification results for human review.", accept: "Acceptance criteria" }
    : { scope: "仅实现本 Ticket，并提交验证结果供人工验收。", accept: "验收标准" };
  const markdown = [
    `# Canvasight Ticket · ${ticket.title}`,
    `${feature.title} → ${issue.title} → ${ticket.title}`,
    headings.scope,
    ticket.description,
    `## ${headings.accept}`,
    ticket.acceptance
  ].join("\n\n");
  return { ticket, markdown };
}
