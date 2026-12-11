import { describe, expect, it, vi } from "vitest";
import type { WorkflowSnapshot } from "../domain/projectWorkflow";
import { projectWorkflowGraph } from "./WorkflowTreeCanvas";

const snapshot = {
  features: [{ id: "f", title: "项目创建", description: "从组织空间创建项目" }],
  issues: [{ id: "i", featureId: "f", title: "创建体验", description: "从表单到结果" }],
  tickets: [
    { id: "a", issueId: "i", title: "创建接口", description: "实现服务", acceptance: "接口可用", status: "accepted", dependsOn: [] },
    { id: "b", issueId: "i", title: "创建表单", description: "实现表单", acceptance: "可输入项目名", status: "in_review", dependsOn: [] },
    { id: "c", issueId: "i", title: "联调", description: "接通表单与接口", acceptance: "创建后可见", status: "todo", dependsOn: ["a", "b"] }
  ]
} satisfies WorkflowSnapshot;

const build = (items = snapshot, onAdd = vi.fn()) => projectWorkflowGraph({
  projectName: "TraceBranch",
  snapshot: items,
  onAdd,
  onSelect: vi.fn()
});

describe("workflow canvas projection", () => {
  it("preserves stable card identities and real hierarchy edges in horizontal layers", () => {
    const { nodes, edges } = build();
    expect(nodes.map((node) => [node.id, node.type])).toEqual([
      ["workflow-project-root", "workflowProject"], ["f", "workflowFeature"], ["i", "workflowIssue"],
      ["a", "workflowTicket"], ["b", "workflowTicket"], ["c", "workflowTicket"]
    ]);
    expect(edges.map(({ source, target }) => [source, target])).toEqual([
      ["workflow-project-root", "f"], ["f", "i"], ["i", "a"], ["i", "b"], ["i", "c"]
    ]);
    for (const { source, target } of edges) {
      expect(nodes.find((node) => node.id === source)!.position.x).toBeLessThan(nodes.find((node) => node.id === target)!.position.x);
    }
  });

  it("derives leaf blockers and parent progress from the shared acceptance state", () => {
    const current = build().nodes;
    expect(current.find((node) => node.id === "c")?.data).toMatchObject({ blockerTitles: ["创建表单"] });
    expect(current.find((node) => node.id === "f")?.data).toMatchObject({ progress: { total: 3, accepted: 1, complete: false } });
    const revised: WorkflowSnapshot = { ...snapshot, tickets: snapshot.tickets.map((ticket) => ticket.id === "b" ? { ...ticket, status: "accepted" } : ticket) };
    const next = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: revised, onAdd: vi.fn(), onSelect: vi.fn() });
    expect(next.nodes.find((node) => node.id === "c")?.data).toMatchObject({ blockerTitles: [] });
  });

  it("binds each add action to the only child kind allowed under its parent", () => {
    const onAdd = vi.fn();
    for (const node of build(snapshot, onAdd).nodes) {
      if (node.data.kind !== "ticket") node.data.add();
    }
    expect(onAdd.mock.calls).toEqual([["feature"], ["issue", "f"], ["ticket", "i"]]);
  });

  it("keeps a parent open when a newly added branch has no tickets", () => {
    const allAccepted = snapshot.tickets.map((ticket) => ({ ...ticket, status: "accepted" as const }));
    const { nodes } = projectWorkflowGraph({ projectName: "TraceBranch", onAdd: vi.fn(), onSelect: vi.fn(), snapshot: {
      ...snapshot, tickets: allAccepted,
      issues: [...snapshot.issues, { id: "empty", featureId: "f", title: "新事项", description: "还没拆 Ticket" }]
    } });
    expect(nodes.find((node) => node.id === "i")?.data).toMatchObject({ progress: { complete: true } });
    for (const id of ["workflow-project-root", "f"]) {
      expect(nodes.find((node) => node.id === id)?.data).toMatchObject({ progress: { accepted: 3, total: 3, complete: false } });
    }
  });
});
