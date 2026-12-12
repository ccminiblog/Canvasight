import { describe, expect, it } from "vitest";
import { canStartTicket, isSkillTicket, specRelativePath, specGate, parseFeatureDraft, pendingDependencies, ticketGroups, ticketProgress, type WorkflowTicket } from "./projectWorkflow";

const approved = (id: string): WorkflowTicket => ({
  id, issueId: "issue", title: id, description: id, acceptance: id, status: "accepted", dependsOn: [], evidence: "verified"
});

describe("project workflow projections", () => {
  it("keeps a joining ticket blocked until every prerequisite passes acceptance", () => {
    const a = approved("a");
    const b = approved("b");
    const c: WorkflowTicket = { ...approved("c"), status: "todo", evidence: undefined, dependsOn: ["a", "b"] };
    const review: WorkflowTicket = { ...b, status: "in_review" };
    expect(pendingDependencies(a, [a, review, c])).toEqual([]);
    expect(pendingDependencies(c, [a, review, c])).toEqual(["b"]);
    expect(pendingDependencies(c, [a, b, c])).toEqual([]);
    expect(pendingDependencies(c, [a, c])).toEqual(["b"]);
  });

  it("requires both a current approved spec and accepted Ticket prerequisites, and preserves accepted baselines", () => {
    const previous = approved("previous");
    const todo: WorkflowTicket = { ...approved("next"), status: "todo", dependsOn: [previous.id], specBinding: { specId: "spec", version: 1 } };
    const spec = { id: "spec", parentId: "feature", title: "Scope", version: 1, revisions: [] };
    expect(canStartTicket(todo, [previous, todo], [spec])).toBe(true);
    expect(canStartTicket(todo, [{ ...previous, status: "in_review" }, todo], [spec])).toBe(false);
    expect(specGate(todo, { ...spec, version: 0 })).toBe("pending");
    expect(canStartTicket(todo, [previous, todo], [{ ...spec, version: 2 }])).toBe(false);
    expect(specGate({ ...todo, status: "accepted" }, { ...spec, version: 2 })).toBeUndefined();
    expect(canStartTicket({ ...todo, specBinding: undefined }, [previous, todo])).toBe(true);
  });

  it("resolves spec references against their source and rejects paths outside the project", () => {
    const path = ".scratch/tenant/spec.md";
    expect(specRelativePath(path, "issues/01-bootstrap.md")).toBe(".scratch/tenant/issues/01-bootstrap.md");
    expect(specRelativePath(path, "../shared/check.md")).toBe(".scratch/shared/check.md");
    for (const href of ["/tmp/x", "//server/path", "../../../outside", "%2e%2e/%2e%2e/%2e%2e/a", "javascript:alert(1)", "a%00b", "#section"]) {
      expect(specRelativePath(path, href)).toBeUndefined();
    }
    expect(isSkillTicket({ ...approved("imported"), skillSource: { path: "issues/01.md" } })).toBe(true);
    expect(isSkillTicket(approved("manual"))).toBe(false);
  });

  it("projects board columns and progress from the same status values", () => {
    const a = approved("a");
    const b: WorkflowTicket = { ...approved("b"), status: "in_progress" };
    const tickets = [a, b];
    expect(ticketGroups(tickets).find((column) => column.status === "in_progress")?.tickets).toEqual([b]);
    expect(ticketProgress(tickets)).toEqual({ total: 2, accepted: 1, complete: false, started: true });
    expect(ticketProgress([])).toEqual({ total: 0, accepted: 0, complete: false, started: false });
    expect(ticketProgress([a])).toEqual({ total: 1, accepted: 1, complete: true, started: true });
  });

  it("allows temporarily empty fields while editing and rejects them on confirmation", () => {
    const task = { key: "a", title: "API", description: "Create project endpoint", acceptance: "Returns a project" };
    const draft = { title: "", description: "Create project", issues: [{ title: "API", description: "Project creation", tickets: [task] }] };
    expect(parseFeatureDraft(JSON.stringify(draft), true)).toEqual(draft);
    expect(parseFeatureDraft(JSON.stringify(draft))).toBeNull();
    expect(parseFeatureDraft(JSON.stringify({ ...draft, title: "Projects" }))).not.toBeNull();
    expect(parseFeatureDraft("{{")).toBeNull();
  });
});
