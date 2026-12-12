import { describe, expect, it } from "vitest";
import type { WorkflowSnapshot } from "../domain/projectWorkflow";
import { projectWorkflowGraph, projectWorkflowGroups } from "./WorkflowTreeCanvas";

const snapshot = {
  features: [{ id: "f", title: "项目创建", description: "从组织空间创建项目" }],
  issues: [{ id: "i", featureId: "f", title: "创建体验", description: "从表单到结果" }],
  tickets: [
    { id: "a", issueId: "i", title: "创建接口", description: "实现服务", acceptance: "接口可用", status: "accepted", dependsOn: [] },
    { id: "b", issueId: "i", title: "创建表单", description: "实现表单", acceptance: "可输入项目名", status: "in_review", dependsOn: [] },
    { id: "c", issueId: "i", title: "联调", description: "接通表单与接口", acceptance: "创建后可见", status: "todo", dependsOn: ["a", "b"] }
  ]
} satisfies WorkflowSnapshot;

const build = (expanded = new Set(["f", "i"])) => projectWorkflowGraph({
  projectName: "TraceBranch",
  snapshot,
  expanded
});

const attachment = {
  id: "managed-brief", kind: "file", originalName: "brief.txt", mime: "text/plain", size: 20,
  storedPath: "/project/.scatter/assets/brief.txt", relativePath: ".scatter/assets/brief.txt",
  fileUrl: "/api/assets/brief.txt", createdAt: "2026-12-12T00:00:00Z", source: "upload"
} as const;

describe("workflow canvas projection", () => {
  it("preserves stable card identities and real hierarchy edges in horizontal layers", () => {
    const { nodes, edges } = build();
    expect(nodes.map((node) => [node.id, node.type])).toEqual([
      ["workflow-project-root", "workflowCard"], ["f", "workflowCard"], ["i", "workflowCard"],
      ["a", "workflowCard"], ["b", "workflowCard"], ["c", "workflowCard"]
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
    const next = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: revised, expanded: new Set(["f", "i"]) });
    expect(next.nodes.find((node) => node.id === "c")?.data).toMatchObject({ blockerTitles: [] });
  });

  it("opens only through features, then reveals or collapses each level", () => {
    expect(build(new Set()).nodes.map(node => node.id)).toEqual(["workflow-project-root", "f"]);
    expect(build(new Set(["f"])).nodes.map(node => node.id)).toEqual(["workflow-project-root", "f", "i"]);
    expect(build(new Set(["i"])).nodes.map(node => node.id)).toEqual(["workflow-project-root", "f"]);
    expect(build().nodes.find(node => node.id === "i")?.data.childCount).toBe(3);
  });

  it("keeps a parent open when a newly added branch has no tickets", () => {
    const allAccepted = snapshot.tickets.map((ticket) => ({ ...ticket, status: "accepted" as const }));
    const { nodes } = projectWorkflowGraph({ projectName: "TraceBranch", expanded: new Set(["f", "i"]), snapshot: {
      ...snapshot, tickets: allAccepted,
      issues: [...snapshot.issues, { id: "empty", featureId: "f", title: "新事项", description: "还没拆 Ticket" }]
    } });
    expect(nodes.find((node) => node.id === "i")?.data).toMatchObject({ progress: { complete: true } });
    for (const id of ["workflow-project-root", "f"]) {
      expect(nodes.find((node) => node.id === id)?.data).toMatchObject({ progress: { accepted: 3, total: 3, complete: false } });
    }
  });

  it("puts a note beneath its own parent without changing ticket totals", () => {
    const { nodes, edges } = projectWorkflowGraph({ projectName: "TraceBranch", expanded: new Set(["f", "i", "c"]), snapshot: {
      ...snapshot, notes: [{ id: "n", parentId: "c", title: "诊断日志", description: "核对输入" }]
    } });
    expect(edges.find(edge => edge.target === "n")).toMatchObject({ source: "c", type: "scatter" });
    expect(nodes.find(node => node.id === "n")?.data).toMatchObject({ kind: "note", body: "核对输入" });
    expect(nodes.find(node => node.id === "f")?.data).toMatchObject({ progress: { total: 3 } });
  });

  it("reveals the full ancestry of a newly created card under collapsed parents", () => {
    const { nodes, edges, revealed } = projectWorkflowGraph({ projectName: "TraceBranch", expanded: new Set(), focusCardId: "n", snapshot: {
      ...snapshot, notes: [{ id: "n", parentId: "c", title: "验收说明", description: "" }]
    } });
    expect([...revealed]).toEqual(["f", "i", "c"]);
    expect(nodes.find(node => node.id === "n")?.data.kind).toBe("note");
    expect(edges.find(edge => edge.target === "n")?.source).toBe("c");
  });

  it("locates a project asset through its real parent without changing Ticket dependencies", () => {
    const withAsset = { ...snapshot, assets: [{ id: "brief", parentId: "c", attachment }] };
    const initial = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: withAsset });
    expect(initial.nodes.map(node => node.id)).toEqual(["workflow-project-root", "f"]);
    const { nodes, edges, revealed } = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: withAsset, focusCardId: "brief" });
    expect([...revealed]).toEqual(["f", "i", "c"]);
    expect(edges.find(edge => edge.target === "brief")?.source).toBe("c");
    expect(nodes.find(node => node.id === "brief")).toMatchObject({ type: "workflowAsset", data: { asset: attachment } });
    expect(nodes.find(node => node.id === "c")?.data).toMatchObject({ blockerTitles: ["创建表单"] });
  });

  it("draws a persisted group behind its visible members without replacing lineage", () => {
    const grouped = { ...snapshot,
      assets: [{ id: "brief", parentId: "f", attachment }],
      groups: [{ id: "bundle", title: "项目材料", description: "待核对", memberIds: ["i", "brief"] }]
    };
    const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped, expanded: new Set(["f", "i"]) });
    const heights = new Map([["i", 250], ["brief", 100]]);
    const [group] = projectWorkflowGroups(grouped, graph.nodes, heights);
    expect(group).toMatchObject({ id: "bundle", type: "workflowGroup", data: { memberCount: 2, assetCount: 1 } });
    for (const member of graph.nodes.filter(node => grouped.groups[0].memberIds.includes(node.id))) {
      expect(member.parentId).toBeUndefined();
      expect(member.position.y).toBeGreaterThan(group.position.y);
      expect(member.position.y + heights.get(member.id)!).toBeLessThan(group.position.y + Number(group.style?.height));
      expect(graph.edges.find(edge => edge.target === member.id)?.source).toBe("f");
    }
    const collapsed = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped });
    expect(projectWorkflowGroups(grouped, collapsed.nodes, heights)).toEqual([]);
  });
});
