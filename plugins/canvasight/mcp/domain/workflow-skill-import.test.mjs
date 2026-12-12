import { describe, expect, it } from "vitest";
import { updateWorkflow } from "./workflow.mjs";

const specId = "spec-foundation";
const pathA = ".scratch/foundation/issues/01-bootstrap.md";
const pathB = ".scratch/foundation/issues/02-isolate.md";
const source = (path, title, dependsOn = []) => ({ path, title, description: `Build ${title}`, acceptance: `Verify ${title}`, dependsOn });
const A = source(pathA, "Bootstrap");
const B = source(pathB, "Isolate", [pathA]);
const sync = (workflow, items, extra) => updateWorkflow(workflow, { action: "sync-skill-tickets", specId, items, ...extra });
function fixture(parentId = "feature") {
  const workflow = { features: [{ id: "feature", title: "Foundation" }], issues: [{ id: "issue", featureId: "feature" }],
    tickets: [], receipts: [] };
  updateWorkflow(workflow, { action: "sync-spec", specId, parentId, title: "Tenant foundation", path: ".scratch/foundation/spec.md", body: "Initial draft" });
  return workflow;
}
function approve(workflow) {
  return updateWorkflow(workflow, { action: "approve-spec", specId, baseVersion: workflow.specs[0].version, draftHash: workflow.specs[0].draft.hash },
    { account: "test", sessionId: "integration-session", at: "2026-12-12T00:00:00.000Z" });
}
const from = (workflow, path) => workflow.tickets.find(ticket => ticket.skillSource?.path === path);

describe("Matt Ticket source synchronization", () => {
  it("turns a Spec into one Issue and source-linked Tickets, resolving forward references in one transaction", () => {
    const w = fixture();
    expect(sync(w, [B, A])).toBe(true);
    const a = from(w, pathA), b = from(w, pathB);
    expect(w.issues).toHaveLength(2);
    expect(a.specBinding).toEqual({ specId, version: 0, path: pathA });
    expect(b.issueId).toBe(a.issueId);
    expect(b.dependsOn).toEqual([a.id]);
    expect(sync(w, [A, B])).toBe(false);
    expect(w.tickets).toHaveLength(2);
    expect(w.issues).toHaveLength(2);
    approve(w);
    expect(from(w, pathA).specBinding.version).toBe(1);
  });

  it("adopts explicit cards without changing parents, acceptance, or prerequisites, and applies later source-only text edits", () => {
    const w = fixture();
    w.issues.push({ id: "other", featureId: "feature" });
    w.tickets.push({ id: "workflow-ticket-1", title: A.title, issueId: "issue", description: "Original description",
      acceptance: "Original acceptance", dependsOn: [], status: "todo" },
    { id: "workflow-ticket-2", title: B.title, issueId: "other", description: "Original B", acceptance: "Original B acceptance",
      dependsOn: ["workflow-ticket-1"], status: "todo" });
    const refs = [{ ...A, ticketId: "workflow-ticket-1" }, { ...B, ticketId: "workflow-ticket-2" }];
    expect(sync(w, refs)).toBe(true);
    expect(from(w, pathA)).toMatchObject({ issueId: "issue", description: "Original description", acceptance: "Original acceptance" });
    expect(from(w, pathB)).toMatchObject({ issueId: "other", dependsOn: ["workflow-ticket-1"] });
    expect(sync(w, refs)).toBe(false);
    expect(sync(w, [{ ...A, description: "Changed at source" }, B])).toBe(true);
    expect(from(w, pathA)).toMatchObject({ description: "Changed at source", acceptance: "Original acceptance" });
    expect(() => sync(w, [{ ...A, ticketId: "workflow-ticket-2" }])).toThrow(/another Ticket/);
  });

  it("keeps edits made only in the UI and rejects conflicting edits without applying the rest of the batch", () => {
    const w = fixture("issue");
    sync(w, [A, B]);
    expect(w.issues).toHaveLength(1);
    const a = from(w, pathA);
    updateWorkflow(w, { action: "edit-card", kind: "ticket", cardId: a.id, base: { title: A.title }, changes: { title: "UI title" } });
    expect(sync(w, [A, B])).toBe(false);
    expect(sync(w, [{ ...A, description: "More specific" }, B])).toBe(true);
    expect(from(w, pathA).title).toBe("UI title");
    const stable = structuredClone(w);
    expect(() => sync(w, [{ ...B, description: "Earlier in the batch" }, { ...A, title: "Source title" }])).toThrow(/same field/);
    expect(w).toEqual(stable);
    expect(sync(w, [{ ...A, title: "UI title", description: "More specific" }])).toBe(true);
    expect(from(w, pathA).title).toBe("UI title");
  });

  it("keeps the approved version and acceptance state after Spec edits, approval and source resync", () => {
    const w = fixture();
    approve(w);
    sync(w, [A]);
    const a = from(w, pathA);
    a.status = "accepted";
    updateWorkflow(w, { action: "sync-spec", specId, parentId: "feature", title: "New basis", baseVersion: 1, body: "Changed." });
    approve(w);
    expect(sync(w, [A])).toBe(false);
    expect(from(w, pathA)).toMatchObject({ status: "accepted", specBinding: { specId, version: 1 } });
    const stable = structuredClone(w);
    expect(() => sync(w, [{ ...A, acceptance: "Different evidence" }])).toThrow(/Expected todo/);
    expect(w).toEqual(stable);
  });

  it("rejects ambiguous identity, missing targets, traversal, duplicate dependencies and cycles atomically", () => {
    const w = fixture();
    for (const items of [[{ ...A, path: "../.ssh/config.md" }], [A, A], [A, { ...B, dependsOn: ["missing.md"] }],
      [A, { ...B, dependsOn: [pathA, pathA] }], [{ ...A, dependsOn: [pathB] }, B], [{ ...A, ticketId: "unknown" }]]) {
      const stable = structuredClone(w);
      expect(() => sync(w, items)).toThrow();
      expect(w).toEqual(stable);
    }
    sync(w, [A, B], { defaultIssueId: "issue" });
    expect(w.issues).toHaveLength(1);
    const a = from(w, pathA);
    expect(() => sync(w, [{ ...A, path: "renamed.md", ticketId: a.id }])).toThrow(/different source/);
    expect(() => sync(w, [A, { ...B, dependsOn: [pathA, a.id] }])).toThrow(/repeat a prerequisite/);
    expect(sync(w, [{ ...A, dependsOn: [pathB] }, { ...B, dependsOn: [] }])).toBe(true);
    expect(from(w, pathA).dependsOn).toEqual([from(w, pathB).id]);
  });
});
