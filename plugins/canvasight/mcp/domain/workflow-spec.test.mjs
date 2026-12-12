import { describe, expect, it } from "vitest";
import { prepareWorkflowTicket, updateWorkflow, workflowReferencesFile, workflowSnapshot } from "./workflow.mjs";

const operator = { account: "local-user", sessionId: "trusted-session", at: "2026-12-12T00:00:00.000Z" };

function fixture() {
  const ticket = { id: "t", issueId: "i", title: "Build fixtures", description: "Implement tenant fixtures", acceptance: "Tests pass", dependsOn: [], status: "todo" };
  const workflow = {
    revision: 1, receipts: [], features: [{ id: "f", title: "Delivery" }],
    issues: [{ id: "i", featureId: "f", title: "Fixtures" }],
    tickets: [ticket, { ...ticket, id: "other", title: "Other" }, { ...ticket, id: "downstream", dependsOn: ["t"] }]
  };
  const apply = (action, input) => updateWorkflow(workflow, { action, ...input }, operator);
  const draft = { specId: "SPEC-1", parentId: "i", title: "Tenant fixtures", body: "Companies A and B", path: "requirements/SPEC-1.md" };
  const binding = { ticketId: "t", specId: "SPEC-1", version: 0, path: "issues/t.md" };
  const approve = () => apply("approve-spec", { specId: draft.specId, baseVersion: workflow.specs[0].version, draftHash: workflow.specs[0].draft.hash });
  const start = { ticketId: "t", specVersion: 1, runId: "tdd-1", skill: "tdd" };
  const report = { ticketId: "t", specVersion: 1, runId: "qa-1", skill: "qa", result: "passed", summary: "Checks passed", path: "evidence/qa.md" };
  return { ticket, workflow, apply, draft, binding, approve, start, report };
}

describe("Spec revisions and Skill evidence", () => {
  it("keeps native review and start gates active across pending, approved and stale revisions", () => {
    const { ticket, workflow, apply, draft, binding, approve, start, report } = fixture();
    expect(apply("sync-spec", draft)).toBe(true);
    const first = structuredClone(workflow.specs[0].draft);
    expect(apply("sync-spec", draft)).toBe(false);
    expect(apply("bind-spec", binding)).toBe(true);
    expect(apply("bind-spec", binding)).toBe(false);
    expect(() => apply("skill-start", start)).toThrow(expect.objectContaining({ code: "workflow_spec_pending" }));
    expect(prepareWorkflowTicket(workflow, "other", "en").ticket.status).toBe("todo");
    expect(() => prepareWorkflowTicket(workflow, "downstream", "en")).toThrow(expect.objectContaining({ code: "workflow_ticket_blocked" }));
    approve();
    expect(ticket.specBinding.version).toBe(1);
    expect(() => prepareWorkflowTicket(workflow, "t", "en", 0)).toThrow(expect.objectContaining({ code: "workflow_spec_version_changed" }));
    expect(prepareWorkflowTicket(workflow, "t", "en", 1).markdown).toContain(first.body);
    expect(apply("skill-start", start)).toBe(true);
    expect(apply("skill-check", report)).toBe(true);
    const approvedReview = ticket.reviewVersion;
    expect(ticket.status).toBe("in_review");
    apply("sync-spec", { ...draft, baseVersion: 1, body: "Check A cannot read B" });
    expect(ticket.specBinding.version).toBe(1);
    expect(workflow.specs[0].revisions[0]).toEqual({ version: 1, ...first, approval: operator });
    const staleHash = workflow.specs[0].draft.hash;
    expect(() => apply("sync-spec", { ...draft, body: "Another draft", baseVersion: 1 })).toThrow(expect.objectContaining({ code: "workflow_spec_draft_changed" }));
    apply("sync-spec", { ...draft, body: "Also check disabled accounts", baseVersion: 1, baseDraftHash: staleHash });
    expect(() => apply("approve-spec", { specId: draft.specId, baseVersion: 1, draftHash: staleHash })).toThrow(expect.objectContaining({ code: "workflow_spec_draft_changed" }));
    approve();
    expect(() => apply("skill-start", start)).toThrow(expect.objectContaining({ code: "workflow_spec_stale" }));
    expect(() => apply("accept", { ticketId: "t", reviewVersion: approvedReview, specVersion: 1 })).toThrow(expect.objectContaining({ code: "workflow_spec_stale" }));
    expect(() => apply("ack-spec", { ...binding, baseVersion: 0, version: 2 })).toThrow(expect.objectContaining({ code: "workflow_spec_version_changed" }));
    expect(apply("ack-spec", { ...binding, baseVersion: 1, version: 2 })).toBe(true);
    expect(ticket.status).toBe("in_progress");
    expect(ticket.evidence).toBeUndefined();
    expect(() => apply("skill-check", { ...report, runId: "stale-delivery" })).toThrow(expect.objectContaining({ code: "workflow_spec_version_changed" }));
    expect(apply("skill-start", { ...start, runId: "tdd-2", specVersion: 2 })).toBe(true);
    expect(apply("skill-check", { ...report, runId: "qa-2", specVersion: 2, baseCheckId: report.runId, baseReviewVersion: approvedReview })).toBe(true);
    expect(() => apply("accept", { ticketId: "t", reviewVersion: approvedReview, specVersion: 2 })).toThrow(expect.objectContaining({ code: "workflow_review_changed" }));
    expect(apply("accept", { ticketId: "t", reviewVersion: ticket.reviewVersion, specVersion: 2 })).toBe(true);
    expect(prepareWorkflowTicket(workflow, "downstream", "en").ticket.status).toBe("todo");
    apply("sync-spec", { ...draft, body: "New scope", baseVersion: 2 });
    approve();
    expect(ticket.status).toBe("accepted");
    expect(ticket.specBinding.version).toBe(2);
    expect(ticket.decisions).toEqual([
      { action: "ack", specId: draft.specId, fromVersion: 1, toVersion: 2, ...operator },
      { action: "accept", specId: draft.specId, specVersion: 2, reviewVersion: 2, evidence: ticket.evidence, ...operator }
    ]);
  });

  it("records failed and successful reports on one Ticket, retaining idempotent history and file references", () => {
    const { ticket, workflow, apply, draft, binding, approve, start, report } = fixture();
    apply("sync-spec", draft);
    apply("bind-spec", binding);
    approve();
    apply("skill-start", start);
    const output = { ticketId: "t", specVersion: 1, runId: "impl-1", skill: "tdd", path: "src/fixtures.mjs", summary: "Add two companies" };
    expect(apply("skill-output", output)).toBe(true);
    expect(ticket.status).toBe("in_progress");
    const failure = { ...report, result: "failed", path: "checks/fail.md", summary: "Two tests failed", baseOutputId: "impl-1" };
    apply("skill-check", failure);
    expect(ticket.status).toBe("in_progress");
    expect(() => apply("submit", { ticketId: "t", evidence: "Skip checks", specVersion: 1 })).toThrow(expect.objectContaining({ code: "workflow_skill_check_failed" }));
    const pass = { ...report, runId: "qa-2", path: "checks/pass.md", baseCheckId: failure.runId, baseOutputId: "impl-1" };
    expect(apply("skill-check", pass)).toBe(true);
    expect(() => apply("skill-check", { ...failure, runId: "late-result" })).toThrow(expect.objectContaining({ code: "workflow_check_basis_changed" }));
    for (const [action, event] of [["skill-start", start], ["skill-output", output], ["skill-check", failure], ["skill-check", pass]]) {
      expect(apply(action, event)).toBe(false);
    }
    expect(() => apply("skill-check", { ...failure, result: "passed" })).toThrow(expect.objectContaining({ code: "workflow_request_reused" }));
    expect(ticket.skillCheck.result).toBe("passed");
    expect(ticket.skillEvents.map(event => event.kind)).toEqual(["start", "output", "check", "check"]);
    expect(workflowReferencesFile(workflow, output.path)).toBe(true);
    expect(ticket.status).toBe("in_review");
    expect(workflowReferencesFile(workflow, "checks/fail.md")).toBe(true);
    expect(workflowReferencesFile(workflow, draft.path)).toBe(true);
    expect(workflowReferencesFile(workflow, "unrelated/private.txt")).toBe(false);
    expect(workflowSnapshot(JSON.parse(JSON.stringify(workflow))).specs).toEqual(workflow.specs);
  });

  it("rejects escaping paths, empty approval and duplicate card IDs", () => {
    const { workflow, apply, draft, approve } = fixture();
    for (const path of ["../secrets", "/tmp/secret", "C:\\notes.txt", "a/../../outside", "a/./b.md", "https://example.test"]) {
      expect(() => apply("sync-spec", { ...draft, path })).toThrow();
    }
    expect(workflow.specs).toBeUndefined();
    expect(() => apply("sync-spec", { ...draft, specId: "i" })).toThrow();
    apply("sync-spec", { ...draft, body: "", path: undefined });
    expect(() => approve()).toThrow();
    expect(workflow.specs[0].version).toBe(0);
  });

  it("requires the reviewed base version even if an earlier approved draft had identical content", () => {
    const { workflow, apply, draft, approve } = fixture();
    apply("sync-spec", draft);
    const old = { specId: draft.specId, baseVersion: 0, draftHash: workflow.specs[0].draft.hash };
    approve();
    expect(apply("approve-spec", old)).toBe(false);
    apply("sync-spec", { ...draft, body: "B", baseVersion: 1 });
    approve();
    apply("sync-spec", { ...draft, baseVersion: 2 });
    expect(() => apply("approve-spec", old)).toThrow(expect.objectContaining({ code: "workflow_spec_version_changed" }));
    expect(workflow.specs[0].version).toBe(2);
    approve();
    expect(workflow.specs[0].version).toBe(3);
  });

  it("uses the daemon's decision identity and preserves the original decision when a request is replayed", () => {
    const { workflow, ticket, apply, draft, binding } = fixture();
    apply("sync-spec", draft);
    apply("bind-spec", binding);
    const forged = { account: "client-supplied", sessionId: "untrusted", at: "1990-01-01" };
    const request = { action: "approve-spec", specId: draft.specId, draftHash: workflow.specs[0].draft.hash,
      baseVersion: 0, actor: forged, approval: forged };
    expect(() => updateWorkflow(workflow, request)).toThrow(expect.objectContaining({ code: "workflow_decision_identity_required" }));
    expect(workflow.specs[0].version).toBe(0);
    expect(updateWorkflow(workflow, request, operator)).toBe(true);
    expect(updateWorkflow(workflow, request, { ...operator, at: "2026-12-12T00:01:00Z" })).toBe(false);
    expect(workflow.specs[0].revisions[0].approval).toEqual(operator);
    ticket.status = "in_progress";
    apply("submit", { ticketId: ticket.id, evidence: "manual evidence", specVersion: 1 });
    const decision = { ticketId: ticket.id, reviewVersion: 1, specVersion: 1, actor: forged, evidence: "client-proposed overwrite" };
    expect(apply("return", decision)).toBe(true);
    expect(apply("return", decision)).toBe(false);
    expect(ticket.decisions).toEqual([{ action: "return", specId: draft.specId, reviewVersion: 1, specVersion: 1, evidence: "manual evidence", ...operator }]);
    expect(workflowSnapshot(JSON.parse(JSON.stringify(workflow))).tickets[0].decisions).toEqual(ticket.decisions);
  });

  it("requires current green evidence for an imported Ticket claimed from the normal canvas Run entry", () => {
    const { workflow, ticket, apply, draft, binding, start, approve, report } = fixture();
    apply("sync-spec", draft);
    apply("bind-spec", binding);
    approve();
    ticket.skillSource = { path: binding.path };
    prepareWorkflowTicket(workflow, ticket.id, "en", 1);
    ticket.status = "in_progress"; // The ordinary Run endpoint claimed and dispatched the Ticket.
    expect(() => apply("submit", { ticketId: "t", evidence: "Manual report", specVersion: 1 })).toThrow(expect.objectContaining({ code: "workflow_skill_check_failed" }));
    expect(apply("skill-start", start)).toBe(true); // The existing executor attaches its stage without dispatching.
    expect(() => apply("skill-start", { ...start, runId: "second-worker" })).toThrow(expect.objectContaining({ code: "workflow_ticket_state_conflict" }));
    apply("skill-check", report);
    apply("return", { ticketId: "t", reviewVersion: 1 });
    expect(() => apply("submit", { ticketId: "t", evidence: "Use old green", specVersion: 1 })).toThrow(expect.objectContaining({ code: "workflow_skill_check_failed" }));
    expect(() => apply("accept", { ticketId: "t", reviewVersion: 1, specVersion: 1 })).toThrow(expect.objectContaining({ code: "workflow_ticket_state_conflict" }));
    apply("skill-check", { ...report, runId: "new-check", baseCheckId: report.runId, baseReviewVersion: 1 });
    expect(ticket.skillCheck.reviewVersion).toBe(2);
    expect(apply("accept", { ticketId: "t", specVersion: 1, reviewVersion: 2 })).toBe(true);
  });
});
