import { describe, expect, it } from "vitest";
import type { WorkflowSnapshot } from "../domain/projectWorkflow";
import { taskNodeHeight, taskNodeHorizontalGap, taskNodeWidth } from "../domain/canvasGraph";
import { moveGroupPositions, projectCollapsedWorkflowGroups, projectWorkflowGraph, projectWorkflowGroupDragPositions, projectWorkflowGroups } from "./WorkflowTreeCanvas";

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

  it("places editable spec drafts beneath their real parent and uses the same approved spec for bound tickets", () => {
    const content = { title: "Scope", body: "first", hash: "first" };
    const spec = { id: "s", parentId: "i", title: "Scope", version: 1, revisions: [{ ...content, version: 1 }],
      draft: { ...content, title: "Updated", body: "second", hash: "second" } };
    const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: { ...snapshot, specs: [spec],
      tickets: snapshot.tickets.map(ticket => ({ ...ticket, specBinding: { specId: "s", version: 1 } })) }, focusCardId: "s" });
    expect(graph.revealed).toEqual(new Set(["f", "i"]));
    expect(graph.nodes.find(node => node.id === "s")?.data).toMatchObject({ kind: "spec", title: "Updated", body: "second" });
    expect(graph.nodes.find(node => node.id === "a")?.data.spec).toBe(spec);
    expect(graph.edges.find(edge => edge.target === "s")?.source).toBe("i");
    expect(graph.nodes.find(node => node.id === "f")?.data.progress).toMatchObject({ total: 3 });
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
    const [group] = projectWorkflowGroups(grouped, graph.nodes, graph.edges, heights);
    expect(group).toMatchObject({ id: "bundle", type: "workflowGroup", data: { memberCount: 2, assetCount: 1 } });
    expect(group.dragHandle).toBeUndefined();
    for (const member of graph.nodes.filter(node => grouped.groups[0].memberIds.includes(node.id))) {
      expect(member.parentId).toBeUndefined();
      expect(member.position.y).toBeGreaterThan(group.position.y);
      expect(member.position.y + heights.get(member.id)!).toBeLessThan(group.position.y + Number(group.style?.height));
      expect(graph.edges.find(edge => edge.target === member.id)?.source).toBe("f");
    }
    const collapsed = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped });
    expect(projectWorkflowGroups(grouped, collapsed.nodes, collapsed.edges, heights)).toEqual([]);
  });

  it("grows and shrinks the group frame with visible child branches", () => {
    const grouped = {
      ...snapshot,
      features: [...snapshot.features, { id: "f2", title: "访问权限", description: "" }],
      groups: [{ id: "bundle", title: "项目创建", description: "", memberIds: ["f", "f2"] }]
    };
    const frame = (expanded: string[]) => {
      const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped, expanded: new Set(expanded) });
      return projectWorkflowGroups(grouped, graph.nodes, graph.edges, new Map())[0];
    };
    const initial = frame([]);
    const throughIssues = frame(["f"]);
    const throughTickets = frame(["f", "i"]);
    expect(throughIssues.data.frameMemberIds).toEqual(["f", "f2", "i"]);
    expect(throughTickets.data).toMatchObject({ frameMemberIds: ["f", "f2", "i", "a", "b", "c"], memberCount: 2 });
    expect(Number(throughIssues.style?.width)).toBeGreaterThan(Number(initial.style?.width));
    expect(Number(throughTickets.style?.width)).toBeGreaterThan(Number(throughIssues.style?.width));
    expect(frame(["i"]).style).toEqual(initial.style);
  });

  it("keeps a branch owned by another group out of the parent frame", () => {
    const grouped = {
      ...snapshot,
      features: [...snapshot.features, { id: "f2", title: "访问权限", description: "" }],
      groups: [
        { id: "outer", title: "项目创建", description: "", memberIds: ["f", "f2"] },
        { id: "inner", title: "创建体验", description: "", memberIds: ["i", "a"] }
      ]
    };
    const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped, expanded: new Set(["f", "i"]) });
    const [outer, inner] = projectWorkflowGroups(grouped, graph.nodes, graph.edges, new Map());
    const [outerWithInnerFolded, folded] = projectWorkflowGroups(grouped, graph.nodes, graph.edges, new Map(), new Set(["inner"]));
    expect(outer.data.frameMemberIds).toEqual(["f", "f2"]);
    expect(inner.data.frameMemberIds).toEqual(["i", "a", "b", "c"]);
    expect(outerWithInnerFolded.style).toEqual(outer.style);
    expect(folded.data.frameMemberIds).toEqual(["i", "a"]);
  });

  it("collapses to a native-sized summary and bundles only external edges", () => {
    const grouped = { ...snapshot, groups: [{ id: "bundle", title: "创建项目", description: "", memberIds: ["i", "a", "b"] }] };
    const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped, expanded: new Set(["f", "i"]) });
    const collapsed = new Set(["bundle"]);
    const [summary] = projectWorkflowGroups(grouped, graph.nodes, graph.edges, new Map(), collapsed);
    expect(summary).toMatchObject({ style: { width: 320, height: 72 }, data: { collapsed: true, frameMemberIds: ["i", "a", "b"] } });
    expect(summary.draggable).toBeUndefined();
    const projection = projectCollapsedWorkflowGroups(grouped, graph.nodes, graph.edges, collapsed, "bundle");
    expect(projection.nodes.filter(node => node.hidden).map(node => node.id)).toEqual(["i", "a", "b"]);
    expect(projection.edges.map(({ source, target }) => [source, target])).toEqual([["workflow-project-root", "f"], ["f", "bundle"], ["bundle", "c"]]);
    expect(projection.edges.find(edge => edge.target === "c")?.data).toMatchObject({ aggregate: true, count: 1, active: true });
    expect(graph.edges.find(edge => edge.target === "c")?.source).toBe("i");
    expect(projectCollapsedWorkflowGroups(grouped, graph.nodes, graph.edges, new Set(), null).edges).toEqual(graph.edges);
  });

  it("counts bundled links and does not persist synthetic paths", () => {
    const grouped = { ...snapshot, groups: [{ id: "bundle", title: "创建项目", description: "", memberIds: ["a", "b"] }] };
    const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped, expanded: new Set(["f", "i"]) });
    const { edges } = projectCollapsedWorkflowGroups(grouped, graph.nodes, graph.edges, new Set(["bundle"]), null);
    expect(edges.find(edge => edge.target === "bundle")).toMatchObject({ source: "i", data: { aggregate: true, count: 2 } });
    expect(graph.edges.filter(edge => edge.source === "i").map(edge => edge.target)).toEqual(["a", "b", "c"]);
  });

  it("offsets every member from its original position, including hidden members", () => {
    const positions = { i: { x: 100, y: 20 }, hidden: { x: 160, y: 100 } };
    const origin = { x: 60, y: 0 };
    expect(moveGroupPositions(positions, origin, { x: 80, y: 10 })).toEqual({ i: { x: 120, y: 30 }, hidden: { x: 180, y: 110 } });
    expect(moveGroupPositions(positions, origin, { x: 95, y: -5 })).toEqual({ i: { x: 135, y: 15 }, hidden: { x: 195, y: 95 } });
    expect(positions.hidden).toEqual({ x: 160, y: 100 });
  });

  it("resolves hidden members of multiple branches in the same layout", () => {
    const grouped = { ...snapshot,
      features: [...snapshot.features, { id: "f2", title: "访问权限", description: "" }],
      issues: [...snapshot.issues, { id: "i2", featureId: "f2", title: "访问管理", description: "" }],
      tickets: [...snapshot.tickets, { ...snapshot.tickets[0], id: "d", issueId: "i2", title: "授权" }]
    };
    const graph = projectWorkflowGraph({ projectName: "TraceBranch", snapshot: grouped, revealCardIds: ["b", "d"] });
    expect([...graph.revealed]).toEqual(["f", "i", "f2", "i2"]);
    const b = graph.nodes.find(node => node.id === "b")!;
    const d = graph.nodes.find(node => node.id === "d")!;
    expect(b.position.x).toBe(d.position.x);
    expect(d.position.y).toBeGreaterThan(b.position.y);
  });

  const branches: WorkflowSnapshot = {
    ...snapshot,
    features: [...snapshot.features, { id: "f2", title: "访问权限", description: "" }],
    issues: [...snapshot.issues,
      { id: "i2", featureId: "f2", title: "用户管理", description: "" },
      { id: "elsewhere", featureId: "f", title: "独立分组", description: "" }
    ],
    tickets: [...snapshot.tickets,
      { ...snapshot.tickets[0], id: "d", issueId: "i2", title: "授权" },
      { ...snapshot.tickets[0], id: "e", issueId: "elsewhere", title: "独立分组成员" },
      { ...snapshot.tickets[0], id: "external", issueId: "elsewhere", title: "独立分组子项" }
    ],
    notes: [{ id: "note", parentId: "a", title: "验收补充说明", description: "" }],
    assets: [{ id: "brief", parentId: "note", attachment }],
    groups: [
      { id: "bundle", title: "项目", description: "", memberIds: ["f", "f2"] },
      { id: "other", title: "另行安排", description: "", memberIds: ["elsewhere", "e"] }
    ]
  };

  it("moves closed branches, preserves saved coordinates, and respects another group's ownership", () => {
    const options = { projectName: "TraceBranch", snapshot: branches, expanded: new Set<string>() };
    const graph = projectWorkflowGraph(options);
    const [group] = projectWorkflowGroups(branches, graph.nodes, graph.edges, new Map());
    const column = taskNodeWidth + taskNodeHorizontalGap;
    const saved = { f: { x: 770, y: 60 }, f2: { x: 770, y: 336 }, b: { x: 1980, y: 240 } };
    const positions = projectWorkflowGroupDragPositions(options, branches.groups![0], graph, group.data.frameMemberIds, saved);
    expect(Object.keys(positions).sort()).toEqual(["a", "b", "brief", "c", "d", "f", "f2", "i", "i2", "note"]);
    expect(positions.b).toEqual(saved.b);
    expect(positions.f).toEqual(saved.f);
    expect(positions.i.x - positions.f.x).toBe(column);
    expect(positions.i2.x - positions.f2.x).toBe(column);
    expect(positions.a.x - positions.i.x).toBe(column);
    expect(positions.d.x - positions.i2.x).toBe(column);
    expect(positions.brief.x - positions.note.x).toBe(column);
    const lane = [positions.a, positions.b, positions.c, positions.d].sort((left, right) => left.y - right.y);
    expect(lane.slice(1).every((point, index) => point.y - lane[index].y >= taskNodeHeight)).toBe(true);
    const moved = moveGroupPositions(positions, { x: 0, y: 0 }, { x: 250, y: 46 });
    expect(moved.i).toEqual({ x: positions.i.x + 250, y: positions.i.y + 46 });
    expect(moved.brief).toEqual({ x: positions.brief.x + 250, y: positions.brief.y + 46 });
  });

  it("moves the hidden branches of a folded summary without pulling in exposed ungrouped cards", () => {
    const options = { projectName: "TraceBranch", snapshot: branches, expanded: new Set(["f"]) };
    const graph = projectWorkflowGraph(options);
    const [group] = projectWorkflowGroups(branches, graph.nodes, graph.edges, new Map(), new Set(["bundle"]));
    const moved = projectWorkflowGroupDragPositions(options, branches.groups![0], graph, group.data.frameMemberIds, {});
    expect(Object.keys(moved).sort()).toEqual(["d", "f", "f2", "i2"]);
    const [expandedGroup] = projectWorkflowGroups(branches, graph.nodes, graph.edges, new Map());
    const expandedPositions = projectWorkflowGroupDragPositions(options, branches.groups![0], graph, expandedGroup.data.frameMemberIds, {});
    expect(expandedPositions.i).toEqual(graph.nodes.find(node => node.id === "i")?.position);
    expect(Object.keys(expandedPositions).sort()).toEqual(["a", "b", "brief", "c", "d", "f", "f2", "i", "i2", "note"]);
  });
});
