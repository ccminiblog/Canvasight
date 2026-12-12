import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { nanoid } from "nanoid";
import { ReactFlowProvider, type Edge, type Node, type NodeChange, type NodeProps, type NodeTypes, type ReactFlowInstance, type XYPosition } from "@xyflow/react";
import type { ConnectedNodeMenuAnchor, ConnectedNodeMenuRequest, CanvasActions } from "../application/CanvasActionsContext";
import { CanvasActionsProvider, useCanvasActions } from "../application/CanvasActionsContext";
import type { Attachment, ScatterAssetNodeData, ScatterGroupNodeData, ScatterNode, ScatterTaskNodeData } from "../../shared/types";
import { assetNodeHeight, assetNodeWidth, flowEdges, groupHeaderHeight, groupMinHeight, groupMinWidth, groupPadding, taskNodeHeight, taskNodeHorizontalGap, taskNodeWidth } from "../domain/canvasGraph";
import { specGate, ticketProgress, type WorkflowSpec, type WorkflowCardKind, type WorkflowChange, type WorkflowGroup, type WorkflowSnapshot, type WorkflowTicket } from "../domain/projectWorkflow";
import { useI18n } from "../lib/i18n";
import { CanvasFlowSurface } from "./CanvasFlowSurface";
import { ConnectedNodeMenu, type ConnectedNodeMenuOption } from "./ConnectedNodeMenu";
import { skillCheckMessage, ticketSpecMessage } from "./WorkflowSpecDetails";
import { AssetNode } from "./AssetNode";
import { GroupNode } from "./GroupNode";
import { TaskNode } from "./TaskNode";
import { Icon } from "./ui/icon";
import { IconButton } from "./ui/icon-button";
import "../styles/workflow-tree.css";

type CardKind = "project" | "spec" | WorkflowCardKind;
type AddOption = WorkflowCardKind | "spec" | "draft";
type StandardEdit = Extract<WorkflowChange, { action: "edit-card" }>;
export type TreeEdit = StandardEdit | (Omit<StandardEdit, "kind"> & { kind: "spec"; spec: WorkflowSpec });
const childKind = { project: "feature", feature: "issue", issue: "ticket" } as const;
const cardIcon = { project: "folder-open", feature: "flag", issue: "stack", ticket: "tasks", note: "notepad", spec: "notepad" } as const;
const projectNodeId = "workflow-project-root";
const fitViewOptions = { padding: 0.14, maxZoom: 1 };
const rowGap = 56;
const columnStride = taskNodeWidth + taskNodeHorizontalGap;
const collapsedGroupSize = { width: 320, height: 72 };
const labels = {
  zh: {
    project: "项目", feature: "功能", issue: "Issue", ticket: "Ticket", note: "补充说明", spec: "规格",
    add: { feature: "新增功能", issue: "新增 Issue", ticket: "新增 Ticket", note: "新增补充说明", spec: "新增规格" },
    draft: "AI 拆解", blocked: "受阻", waiting: "等待验收", criteria: "验收",
    complete: "已实现", canvas: "项目工作流树画布", missingCriteria: "请先填写验收条件",
    expand: "展开子卡", collapse: "折叠子卡", detail: "查看 Ticket 详情", start: "开始 Ticket",
    statuses: { todo: "未开始", in_progress: "开发中", in_review: "待验收", accepted: "已验收" }
  },
  en: {
    project: "Project", feature: "Feature", issue: "Issue", ticket: "Ticket", note: "Note", spec: "Spec",
    add: { feature: "Add feature", issue: "Add issue", ticket: "Add ticket", note: "Add note", spec: "Add spec" },
    draft: "AI draft", blocked: "Blocked", waiting: "Waiting for acceptance", criteria: "Acceptance",
    complete: "Implemented", canvas: "Project workflow tree canvas", missingCriteria: "Add acceptance criteria before starting",
    expand: "Expand child cards", collapse: "Collapse child cards", detail: "Open ticket details", start: "Start ticket",
    statuses: { todo: "To do", in_progress: "In progress", in_review: "In review", accepted: "Accepted" }
  }
};

type TreeCardData = ScatterTaskNodeData & {
  kind: CardKind;
  hasParent: boolean;
  hasChild: boolean;
  childCount: number;
  expanded: boolean;
  progress?: ReturnType<typeof ticketProgress>;
  ticket?: WorkflowTicket;
  spec?: WorkflowSpec;
  selectSpec?: () => void;
  openSpecReference?: (href: string) => void;
  blockerTitles?: string[];
  toggle?: () => void;
  selectTicket?: () => void;
  startTicket?: () => void;
  busy?: boolean;
  onTitleFocused?: () => void;
};
type TreeFlowNode = Node<TreeCardData, "workflowCard"> & { type: "workflowCard" };
type TreeAssetData = ScatterAssetNodeData & { canRemove?: boolean; canReplace?: boolean };
type TreeAssetNode = Node<TreeAssetData, "workflowAsset"> & { type: "workflowAsset" };
type TreeMemberNode = TreeFlowNode | TreeAssetNode;
type TreeGroupData = ScatterGroupNodeData & { memberCount: number; assetCount: number; collapsed: boolean; frameMemberIds: string[] };
type TreeGroupNode = Node<TreeGroupData, "workflowGroup"> & { type: "workflowGroup" };

type GraphOptions = {
  projectName: string;
  snapshot: WorkflowSnapshot;
  expanded?: ReadonlySet<string>;
  heights?: ReadonlyMap<string, number>;
  focusCardId?: string | null;
  revealCardIds?: readonly string[];
  onToggle?: (nodeId: string) => void;
  onSelect?: (ticket: WorkflowTicket) => void;
  onSelectSpec?: (spec: WorkflowSpec) => void;
  onSpecReference?: (sourcePath: string | undefined, href: string) => void;
  onStart?: (ticket: WorkflowTicket) => void;
  busy?: boolean;
};

type TreeProps = Pick<GraphOptions, "projectName" | "snapshot" | "onSelect" | "onSelectSpec" | "onSpecReference" | "onStart" | "busy"> & {
  ref?: Ref<WorkflowTreeControls>;
  projectPath: string;
  onAdd: (kind: WorkflowCardKind | "spec", parentId?: string) => void;
  onEdit: (edit: TreeEdit) => Promise<void>;
  onDraft: () => void;
  selectedTicketId?: string | null;
  focusCardId?: string | null;
  onFocusHandled?: (id: string) => void;
  onSelectionChange?: (id: string | null, selectedIds: string[]) => void;
  onEditGroup?: (id: string, patch: { title?: string; description?: string }) => void;
  onUngroup?: (ids: string[]) => void;
  onRemoveAsset?: (id: string) => void;
  onReplaceAsset?: (id: string) => void;
  onZoomChange?: (zoom: number) => void;
  panModeActive?: boolean;
  onMoveCard?: (id: string, previous: XYPosition, next: XYPosition) => void;
  positionRestore?: { id: string; position: XYPosition } | null;
  onMoveGroup?: (previous: Record<string, XYPosition | null>, next: Record<string, XYPosition>) => void;
  restoreGroupPositions?: Record<string, XYPosition | null> | null;
};

export interface WorkflowTreeControls {
  fit(): void;
  zoom(zoom: number): void;
  addChild(anchor: ConnectedNodeMenuAnchor): void;
  locate(id: string): void;
}

function WorkflowTreeNode({ data, ...props }: NodeProps<TreeFlowNode>) {
  const { language } = useI18n();
  const copy = labels[language];
  const gatedSpec = data.ticket && specGate(data.ticket, data.spec);
  const blocked = data.ticket?.status === "todo" && (Boolean(data.blockerTitles?.length) || Boolean(gatedSpec));
  const zh = language === "zh";
  const missingCriteria = data.ticket?.status === "todo" && !data.ticket.acceptance.trim();
  const status = data.ticket ? blocked ? "blocked" : data.ticket.status : undefined;
  const progress = data.progress;
  const stateLabel = status ? status === "blocked" ? copy.blocked : copy.statuses[status]
    : progress ? progress.complete ? copy.complete : progress.started ? copy.statuses.in_progress : copy.statuses.todo : null;
  const expandLabel = data.expanded ? copy.collapse : copy.expand;
  const details = (
    <div className="workflow-native-meta">
      <div className="workflow-native-meta-row">
        <span className="workflow-native-kind"><Icon name={cardIcon[data.kind]} size={14} />{copy[data.kind]}</span>
        {stateLabel && <span className="workflow-native-status">{stateLabel}{progress && ` · ${progress.accepted}/${progress.total}`}</span>}
        {data.childCount > 0 && <button type="button" className="workflow-child-count nodrag nopan" onClick={data.toggle}
          aria-label={`${expandLabel} · ${data.title} (${data.childCount})`} title={expandLabel} aria-expanded={data.expanded}>
          <span aria-hidden="true">{data.expanded ? "−" : "+"}</span> {data.childCount}
        </button>}
      </div>
      {data.kind === "spec" && data.spec && <button type="button" className="workflow-child-count nodrag nopan" onClick={data.selectSpec}>
        {data.spec.version ? (zh ? "已批准" : "Approved") + " · v" + data.spec.version : (zh ? "待批准" : "Awaiting approval")}
        {data.spec.draft && data.spec.version > 0 && (zh ? " · 有新草稿" : " · New draft")}
        {" · "}{zh ? "查看规格" : "View spec"}
      </button>}
      {data.ticket?.specBinding && <small className={gatedSpec ? "workflow-blocked" : undefined}>{ticketSpecMessage(data.ticket, data.spec, zh)}</small>}
      {data.ticket && (data.ticket.skillRun || data.ticket.skillCheck) && <small>{skillCheckMessage(data.ticket, zh)}</small>}
      {data.ticket && <p className="workflow-native-criterion">
        <strong>{data.blockerTitles?.length ? copy.waiting : copy.criteria}</strong> {data.blockerTitles?.length ? data.blockerTitles.join(" · ") : missingCriteria ? copy.missingCriteria : data.ticket.acceptance}
      </p>}
    </div>
  );
  return <TaskNode {...props} type="task" data={data} workflow={{ kind: data.kind, status, details,
    hasParent: data.hasParent, hasChild: data.hasChild, canAdd: data.kind !== "note" && data.kind !== "spec", onTitleFocused: data.onTitleFocused, onOpenSpecReference: data.openSpecReference,
    controls: data.ticket && <>
      {data.ticket.status === "todo" && <IconButton className="nodrag nopan" icon="play-1" filled={false} size="lg"
        aria-label={copy.start} title={gatedSpec ? ticketSpecMessage(data.ticket, data.spec, zh) : blocked ? `${copy.waiting}: ${data.blockerTitles?.join(" · ")}` : missingCriteria ? copy.missingCriteria : copy.start}
        disabled={blocked || missingCriteria || data.busy} onClick={data.startTicket} />}
      <IconButton className="nodrag nopan" icon="dots-horizontal" filled={false} size="lg" aria-label={copy.detail} title={copy.detail} onClick={data.selectTicket} />
    </>
  }} />;
}

function WorkflowAssetNode({ data, ...props }: NodeProps<TreeAssetNode>) {
  return <AssetNode {...props} data={data} type="asset" workflow={{ canRemove: Boolean(data.canRemove), canReplace: Boolean(data.canReplace) }} />;
}

function WorkflowGroupNode({ data, ...props }: NodeProps<TreeGroupNode>) {
  return <GroupNode {...props} data={data} type="group" workflow={{ memberCount: data.memberCount, assetCount: data.assetCount, collapsed: data.collapsed }} />;
}

const nodeTypes = { workflowCard: WorkflowTreeNode, workflowAsset: WorkflowAssetNode, workflowGroup: WorkflowGroupNode } as NodeTypes;

export function projectWorkflowGraph({ projectName, snapshot, expanded, heights, focusCardId, revealCardIds, onToggle, onSelect, onSelectSpec, onSpecReference, onStart, busy }: GraphOptions) {
  const nodes: TreeMemberNode[] = [];
  const edges: Edge[] = [];
  type Branch = { id: string; kind: CardKind | "asset"; title: string; body: string; children: Branch[]; progress?: ReturnType<typeof ticketProgress>; ticket?: WorkflowTicket; spec?: WorkflowSpec; asset?: Attachment };
  const assetsFor = (id: string): Branch[] => (snapshot.assets ?? []).filter(asset => asset.parentId === id).map(({ id: assetId, attachment }) => ({
    id: assetId, kind: "asset", title: attachment.originalName, body: "", asset: attachment, children: []
  }));
  const supplementalCards = (id: string): Branch[] => [
    ...(snapshot.specs ?? []).filter(spec => spec.parentId === id).map((spec): Branch => {
      const text = spec.draft ?? spec.revisions.find(revision => revision.version === spec.version);
      return { id: spec.id, kind: "spec", title: text?.title ?? spec.title, body: text?.body ?? "", spec, children: [] };
    }),
    ...(snapshot.notes ?? []).filter(note => note.parentId === id).map((note): Branch => ({
      id: note.id, kind: "note", title: note.title, body: note.description, children: assetsFor(note.id)
    })),
    ...assetsFor(id)
  ];
  const features = snapshot.features.map((feature): Branch => {
    const issues = snapshot.issues.filter((issue) => issue.featureId === feature.id);
    const issueIds = new Set(issues.map((issue) => issue.id));
    const progress = ticketProgress(snapshot.tickets.filter((ticket) => issueIds.has(ticket.issueId)));
    const children = issues.map((issue): Branch => {
      const tickets = snapshot.tickets.filter((ticket) => ticket.issueId === issue.id);
      return { id: issue.id, kind: "issue", title: issue.title, body: issue.description,
        progress: ticketProgress(tickets), children: [...tickets.map((ticket): Branch => ({
          id: ticket.id, kind: "ticket", title: ticket.title, body: ticket.description, ticket, children: supplementalCards(ticket.id)
        })), ...supplementalCards(issue.id)] };
    });
    progress.complete = children.length > 0 && children.every((issue) => issue.progress?.complete);
    return { id: feature.id, kind: "feature", title: feature.title, body: feature.description, progress, children: [...children, ...supplementalCards(feature.id)] };
  });
  const progress = ticketProgress(snapshot.tickets);
  progress.complete = features.length > 0 && features.every(feature => feature.progress?.complete);
  const root: Branch = { id: projectNodeId, kind: "project", title: snapshot.project?.title ?? projectName, body: snapshot.project?.description ?? "",
    progress, children: [...features, ...supplementalCards(projectNodeId)] };
  const lineage = new Map<string, string[]>();
  function indexLineage(branch: Branch) {
    if (!branch.children.length) return;
    lineage.set(branch.id, branch.children.map(child => child.id));
    for (const child of branch.children) indexLineage(child);
  }
  indexLineage(root);
  const accepted = new Set(snapshot.tickets.filter(ticket => ticket.status === "accepted").map(ticket => ticket.id));
  const ticketTitles = new Map(snapshot.tickets.map(ticket => [ticket.id, ticket.title]));
  const spanById = new Map<string, number>();
  const height = (branch: Branch) => heights?.get(branch.id) ?? taskNodeHeight;

  function pathToCard(branch: Branch, id: string): Branch[] | undefined {
    if (branch.id === id) return [branch];
    for (const child of branch.children) {
      const path = pathToCard(child, id);
      if (path) return [branch, ...path];
    }
  }

  const revealed = new Set<string>();
  for (const id of [...(revealCardIds ?? []), ...(focusCardId ? [focusCardId] : [])]) {
    const cardPath = pathToCard(root, id);
    if (!cardPath || cardPath.length < 2) continue;
    for (const branch of cardPath.slice(1, -1)) revealed.add(branch.id);
    if (cardPath[1].kind !== "feature") revealed.add("root-notes");
  }
  const branchOpen = (id: string) => Boolean(expanded?.has(id) || revealed.has(id));
  const isExpanded = (branch: Branch) => branch.kind === "project" || branchOpen(branch.id);
  const childrenOf = (branch: Branch) => !isExpanded(branch) ? [] : branch.kind === "project" && !branchOpen("root-notes")
    ? branch.children.filter(child => child.kind === "feature") : branch.children;

  function measure(branch: Branch): number {
    const children = childrenOf(branch);
    const span = Math.max(height(branch), children.reduce((sum, child) => sum + measure(child), 0) + rowGap * Math.max(0, children.length - 1));
    spanById.set(branch.id, span);
    return span;
  }

  function place(branch: Branch, depth: number, start: number) {
    const { id, title, body, kind, ticket, asset } = branch;
    const span = spanById.get(id) ?? height(branch);
    const shown = childrenOf(branch);
    const isRoot = kind === "project";
    const allChildCount = branch.children.length;
    const count = isRoot ? branch.children.filter(child => child.kind !== "feature").length : allChildCount;
    const position = { x: depth * columnStride, y: start + (span - height(branch)) / 2 };
    if (kind === "asset" && asset) {
      nodes.push({ id, type: "workflowAsset", connectable: false, selectable: true, ariaLabel: title, position,
        data: { title, description: body, asset, role: "reference" } });
      return;
    }
    if (kind === "asset") return;
    nodes.push({ id, type: "workflowCard", connectable: false, selectable: true, ariaLabel: title, position,
      data: {
        kind, title, body, hasParent: depth > 0, hasChild: shown.length > 0, childCount: count, expanded: isRoot ? branchOpen("root-notes") : isExpanded(branch),
        progress: branch.progress, ticket, spec: branch.spec ?? (ticket?.specBinding ? snapshot.specs?.find(spec => spec.id === ticket.specBinding!.specId) : undefined),
        openSpecReference: branch.spec && (href => onSpecReference?.(branch.spec!.draft?.path ?? branch.spec!.path, href)),
        selectSpec: branch.spec && (() => onSelectSpec?.(branch.spec!)), blockerTitles: ticket?.dependsOn.filter(dep => !accepted.has(dep)).map(dep => ticketTitles.get(dep) ?? dep),
        attachments: [], effort: "medium", runMode: "node", busy,
        toggle: () => onToggle?.(isRoot ? "root-notes" : id),
        selectTicket: ticket && (() => onSelect?.(ticket)), startTicket: ticket && (() => onStart?.(ticket))
      }
    });
    let y = start;
    for (const child of shown) {
      edges.push({ id: `workflow-lineage-${child.id}`, source: id, target: child.id, type: "scatter", selectable: false, className: "workflow-lineage-edge" });
      place(child, depth + 1, y);
      y += (spanById.get(child.id) ?? height(child)) + rowGap;
    }
  }
  measure(root);
  place(root, 0, 0);
  return { nodes, edges, revealed, lineage };
}

const memberWidth = (node: TreeMemberNode) => node.type === "workflowAsset" ? assetNodeWidth : taskNodeWidth;
const workflowGroupOwners = (groups: readonly WorkflowGroup[]) => new Map(groups.flatMap(group => group.memberIds.map(id => [id, group.id] as const)));

function extendGroupBranch(groupId: string, ids: Set<string>, childrenById: ReadonlyMap<string, string[]>, owners: ReadonlyMap<string, string>,
  includeChild: (id: string) => boolean) {
  // The set iterator also visits descendants added during the traversal.
  for (const id of ids) {
    for (const childId of childrenById.get(id) ?? []) {
      const owner = owners.get(childId);
      if ((!owner || owner === groupId) && includeChild(childId)) ids.add(childId);
    }
  }
}

export function projectWorkflowGroups(snapshot: WorkflowSnapshot, nodes: TreeMemberNode[], edges: Edge[], heights: ReadonlyMap<string, number>, collapsedIds: ReadonlySet<string> = new Set()): TreeGroupNode[] {
  const groups = snapshot.groups ?? [];
  if (!groups.length) return [];
  const byId = new Map(nodes.map(node => [node.id, node]));
  const assetIds = new Set((snapshot.assets ?? []).map(asset => asset.id));
  const ownerById = workflowGroupOwners(groups);
  const childrenById = new Map<string, string[]>();
  for (const { source, target } of edges) {
    const children = childrenById.get(source);
    if (children) children.push(target);
    else childrenById.set(source, [target]);
  }
  return groups.flatMap(group => {
    const collapsed = collapsedIds.has(group.id);
    const frameIds = new Set(group.memberIds.filter(id => byId.has(id)));
    if (!collapsed) extendGroupBranch(group.id, frameIds, childrenById, ownerById, () => true);
    const members = [...frameIds].flatMap(id => byId.get(id) ?? []);
    if (!members.length) return [];
    const left = Math.min(...members.map(node => node.position.x)) - groupPadding;
    const top = Math.min(...members.map(node => node.position.y)) - groupPadding - groupHeaderHeight;
    const right = Math.max(...members.map(node => node.position.x + memberWidth(node))) + groupPadding;
    const bottom = Math.max(...members.map(node => node.position.y + (heights.get(node.id) ?? taskNodeHeight))) + groupPadding;
    return [{ id: group.id, type: "workflowGroup", position: { x: left, y: top }, ariaLabel: group.title,
      connectable: false, selectable: true, zIndex: 0,
      style: collapsed ? collapsedGroupSize : { width: Math.max(groupMinWidth, right - left), height: Math.max(groupMinHeight, bottom - top) },
      data: { title: group.title, description: group.description, memberCount: group.memberIds.length, collapsed, frameMemberIds: members.map(node => node.id),
        assetCount: group.memberIds.filter(id => assetIds.has(id)).length } }];
  });
}

export function projectCollapsedWorkflowGroups(snapshot: WorkflowSnapshot, nodes: TreeMemberNode[], edges: Edge[], collapsed: ReadonlySet<string>, activeId: string | null) {
  if (!collapsed.size) return { nodes, edges };
  const hiddenMembers = new Map<string, string>();
  for (const group of snapshot.groups ?? []) {
    if (collapsed.has(group.id)) for (const id of group.memberIds) hiddenMembers.set(id, group.id);
  }
  // Give the existing edge aggregator only the collapsed membership projection. The arrays
  // that carry the workflow's actual lineage are kept independent from display group state.
  const projected: ScatterNode[] = nodes.map(node => node.type === "workflowAsset"
    ? { id: node.id, position: node.position, type: "asset", data: node.data, parentId: hiddenMembers.get(node.id) }
    : { id: node.id, position: node.position, type: "task", data: node.data, parentId: hiddenMembers.get(node.id) });
  return {
    nodes: nodes.map(node => hiddenMembers.has(node.id) ? { ...node, hidden: true, selected: false } : node),
    edges: flowEdges(edges.map(({ id, source, target }) => ({ id, source, target })), projected, [...collapsed], activeId, null, null, null)
      .map(edge => ({ ...edge, selectable: false, className: "workflow-lineage-edge" }))
  };
}

export function moveGroupPositions(previous: Record<string, XYPosition>, origin: XYPosition, position: XYPosition): Record<string, XYPosition> {
  const offsetX = position.x - origin.x;
  const offsetY = position.y - origin.y;
  return Object.fromEntries(Object.entries(previous).map(([id, point]) => [id, { x: point.x + offsetX, y: point.y + offsetY }]));
}

function unoccupiedCardPosition(node: TreeMemberNode, { x, y }: XYPosition, nodes: TreeMemberNode[], heights: ReadonlyMap<string, number>): XYPosition {
  const heightOf = (card: TreeMemberNode) => heights.get(card.id) ?? (card.type === "workflowAsset" ? assetNodeHeight : taskNodeHeight);
  const height = heightOf(node);
  const occupied = nodes.filter(other => other.id !== node.id && Math.abs(other.position.x - x) < taskNodeWidth + rowGap)
    .map(other => ({ top: other.position.y - height - rowGap, bottom: other.position.y + heightOf(other) + rowGap }));
  const candidates = [y, ...occupied.flatMap(({ top, bottom }) => [top, bottom])];
  candidates.sort((a, b) => Math.abs(a - y) - Math.abs(b - y));
  return { x, y: candidates.find(position => occupied.every(({ top, bottom }) => position <= top || position >= bottom)) ?? node.position.y };
}

function newCardPosition(node: TreeMemberNode, parent: TreeMemberNode, nodes: TreeMemberNode[], heights: ReadonlyMap<string, number>): XYPosition {
  return unoccupiedCardPosition(node, { x: parent.position.x + columnStride, y: parent.position.y }, nodes, heights);
}

export function projectWorkflowGroupDragPositions(options: GraphOptions, group: WorkflowGroup, graph: ReturnType<typeof projectWorkflowGraph>,
  frameMemberIds: readonly string[], moved: Readonly<Record<string, XYPosition>>) {
  const visible = new Map(graph.nodes.map(node => [node.id, node.position]));
  const positions = new Map([...visible, ...Object.entries(moved)]);
  const members = new Set([...group.memberIds, ...frameMemberIds]);
  // A collapsed summary exposes ungrouped cards outside its frame. Their branches stay in place.
  extendGroupBranch(group.id, members, graph.lineage, workflowGroupOwners(options.snapshot.groups ?? []), id => !visible.has(id));
  const missing = new Set([...members].filter(id => !positions.has(id)));

  if (missing.size) {
    const joint = projectWorkflowGraph({ ...options, revealCardIds: [...missing] });
    const layout = new Map(joint.nodes.map(node => [node.id, node.position]));
    const parents = new Map(joint.edges.map(edge => [edge.target, edge.source]));
    const occupied = joint.nodes.filter(node => !missing.has(node.id)).map(node => ({ ...node, position: positions.get(node.id) ?? node.position }));
    const heights = options.heights ?? new Map<string, number>();
    for (const node of joint.nodes) {
      if (!missing.has(node.id)) continue;
      const parentId = parents.get(node.id);
      const anchored = parentId ? positions.get(parentId) : undefined;
      const original = parentId ? layout.get(parentId) : undefined;
      const desired = anchored && original ? {
        x: anchored.x + node.position.x - original.x,
        y: anchored.y + node.position.y - original.y
      } : node.position;
      const position = unoccupiedCardPosition(node, desired, occupied, heights);
      positions.set(node.id, position);
      occupied.push({ ...node, position });
    }
  }

  return Object.fromEntries([...members].flatMap(id => {
    const position = positions.get(id);
    return position ? [[id, position]] : [];
  }));
}

function readNodePositions(storageKey: string): Record<string, XYPosition> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, position]) => position && Number.isFinite(position.x) && Number.isFinite(position.y)));
  } catch {
    return {};
  }
}

function readCollapsedIds(storageKey: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

export function WorkflowTreeCanvas(props: TreeProps) {
  const parentActions = useCanvasActions();
  const { language } = useI18n();
  const copy = labels[language];
  const canvas = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const storageKey = `canvasight.workflow-tree.positions:${props.projectPath}`;
  const collapseKey = `canvasight.workflow-tree.collapsed-groups:${props.projectPath}`;
  const [moved, setMoved] = useState(() => readNodePositions(storageKey));
  const [collapsed, setCollapsed] = useState(() => readCollapsedIds(collapseKey));
  const [heights, setHeights] = useState(new Map<string, number>());
  const [expanded, setExpanded] = useState(new Set<string>());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [locateId, setLocateId] = useState<string | null>(null);
  const [menu, setMenu] = useState<ConnectedNodeMenuRequest | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, TreeEdit>>({});
  const activeEdits = useRef(new Map<string, TreeEdit>());
  const reportedSelection = useRef<string[]>([]);
  const dragOrigin = useRef<{ id: string; position: XYPosition; group?: { members: Record<string, XYPosition>; previous: Record<string, XYPosition | null> } } | null>(null);
  const live = useRef({ props, nodes: new Map<string, TreeCardData>(), groups: new Map<string, TreeGroupNode>(), activeId: null as string | null });

  const savePositions = useCallback((positions: Record<string, XYPosition | null>) => {
    setMoved(current => {
      const next = { ...current };
      for (const [id, position] of Object.entries(positions)) {
        if (position) next[id] = position;
        else delete next[id];
      }
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // A disabled browser store leaves the current layout in memory.
      }
      return next;
    });
  }, [storageKey]);

  const saveNodePosition = useCallback((id: string, position: XYPosition) => savePositions({ [id]: position }), [savePositions]);

  useEffect(() => {
    try { localStorage.setItem(collapseKey, JSON.stringify([...collapsed])); } catch { /* Browser storage is optional. */ }
  }, [collapseKey, collapsed]);

  const toggle = useCallback((id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const { focusCardId, onFocusHandled, positionRestore } = props;
  const revealId = focusCardId ?? locateId;
  const revealGroup = revealId ? props.snapshot.groups?.find(group => group.memberIds.includes(revealId))?.id : undefined;
  const visibleCollapsed = useMemo(() => {
    if (!revealGroup || !collapsed.has(revealGroup)) return collapsed;
    return new Set([...collapsed].filter(id => id !== revealGroup));
  }, [collapsed, revealGroup]);
  useEffect(() => {
    if (revealGroup) setCollapsed(current => current.has(revealGroup) ? new Set([...current].filter(id => id !== revealGroup)) : current);
  }, [revealGroup]);
  const graph = useMemo(() => projectWorkflowGraph({ projectName: props.projectName, snapshot: props.snapshot, expanded, heights,
    focusCardId: revealId, onToggle: toggle, onSelect: props.onSelect, onSelectSpec: props.onSelectSpec, onSpecReference: props.onSpecReference, onStart: props.onStart, busy: props.busy }),
  [props.projectName, props.snapshot, props.onSelect, props.onSelectSpec, props.onSpecReference, props.onStart, props.busy, expanded, heights, revealId, toggle]);
  const positionedNodes = useMemo(() => graph.nodes.map(node => moved[node.id] ? { ...node, position: moved[node.id] } : node), [graph.nodes, moved]);
  const focusedCard = positionedNodes.find(node => node.id === focusCardId);
  const focusParent = positionedNodes.find(node => node.id === graph.edges.find(edge => edge.target === focusCardId)?.source);
  const focusPosition = useMemo(() => focusedCard && focusParent && !moved[focusedCard.id]
    ? newCardPosition(focusedCard, focusParent, positionedNodes, heights) : null, [focusedCard, focusParent, positionedNodes, heights, moved]);
  const groups = useMemo(() => projectWorkflowGroups(props.snapshot, positionedNodes, graph.edges, heights, visibleCollapsed),
    [props.snapshot, positionedNodes, graph.edges, heights, visibleCollapsed]);
  const hiddenSelection = useMemo(() => new Set((props.snapshot.groups ?? []).filter(group => visibleCollapsed.has(group.id)).flatMap(group => group.memberIds)), [props.snapshot.groups, visibleCollapsed]);
  const locatedCard = !focusedCard ? [...positionedNodes, ...groups].find(node => node.id === locateId) : undefined;
  const visibleSelection = useMemo(() => {
    const forced = focusedCard?.id ?? locatedCard?.id;
    if (forced) return [forced];
    const visible = new Set([...positionedNodes, ...groups].map(node => node.id));
    return selectedIds.filter(id => visible.has(id) && !hiddenSelection.has(id));
  }, [focusedCard?.id, locatedCard?.id, selectedIds, positionedNodes, groups, hiddenSelection]);
  const selection = useMemo(() => new Set(visibleSelection), [visibleSelection]);
  const activeId = visibleSelection.at(-1) ?? null;

  const centerCard = useCallback((id: string, position: XYPosition, parent?: TreeMemberNode, width = taskNodeWidth) => {
    const instance = canvas.current;
    if (!instance) return;
    const zoom = Math.max(0.65, instance.getViewport().zoom);
    const height = heights.get(id) ?? taskNodeHeight;
    const viewport = surface.current?.getBoundingClientRect();
    if (parent && viewport) {
      const left = Math.min(parent.position.x, position.x);
      const right = Math.max(parent.position.x + memberWidth(parent), position.x + width);
      const top = Math.min(parent.position.y, position.y);
      const bottom = Math.max(parent.position.y + (heights.get(parent.id) ?? taskNodeHeight), position.y + height);
      if ((right - left) * zoom < viewport.width - 72 && (bottom - top) * zoom < viewport.height - 72) {
        void instance.setCenter((left + right) / 2, (top + bottom) / 2, { zoom });
        return;
      }
    }
    void instance.setCenter(position.x + width / 2, position.y + height / 2, { zoom });
  }, [heights]);

  const nodes = useMemo(() => positionedNodes.map((node): TreeMemberNode => {
    if (node.type === "workflowAsset") {
      return { ...node, selected: selection.has(node.id), data: { ...node.data, canRemove: Boolean(props.onRemoveAsset), canReplace: Boolean(props.onReplaceAsset) } };
    }
    const local = optimistic[node.id]?.changes;
    const requestingFocus = node.id === focusedCard?.id;
    const position = requestingFocus && focusPosition ? focusPosition : node.position;
    return { ...node, position, selected: selection.has(node.id),
      data: { ...node.data, title: local?.title ?? node.data.title, body: local?.description ?? node.data.body,
        onTitleFocused: requestingFocus ? () => {
          setSelectedIds([node.id]);
          setExpanded(current => new Set([...current, ...graph.revealed]));
          if (focusPosition) saveNodePosition(node.id, focusPosition);
          centerCard(node.id, position, focusParent);
          onFocusHandled?.(node.id);
        } : undefined }
    };
  }), [positionedNodes, optimistic, focusedCard, focusParent, focusPosition, selection, graph.revealed, saveNodePosition, centerCard, onFocusHandled, props.onRemoveAsset, props.onReplaceAsset]);
  const projected = useMemo(() => projectCollapsedWorkflowGroups(props.snapshot, nodes, graph.edges, visibleCollapsed, activeId), [props.snapshot, nodes, graph.edges, visibleCollapsed, activeId]);
  const renderNodes = useMemo(() => [
    ...groups.map(group => ({ ...group, selected: selection.has(group.id) })), ...projected.nodes
  ], [groups, projected.nodes, selection]);
  live.current = { props, nodes: new Map(nodes.flatMap(node => node.type === "workflowCard" ? [[node.id, node.data]] : [])),
    groups: new Map(groups.map(group => [group.id, group])), activeId };

  useEffect(() => {
    const previous = reportedSelection.current;
    if (previous.length === visibleSelection.length && previous.every((id, index) => id === visibleSelection[index])) return;
    reportedSelection.current = visibleSelection;
    live.current.props.onSelectionChange?.(activeId, visibleSelection);
  }, [activeId, visibleSelection]);

  useEffect(() => {
    if (positionRestore) saveNodePosition(positionRestore.id, positionRestore.position);
  }, [positionRestore, saveNodePosition]);

  useEffect(() => {
    if (props.restoreGroupPositions) savePositions(props.restoreGroupPositions);
  }, [props.restoreGroupPositions, savePositions]);

  useEffect(() => {
    if (!locateId || focusCardId) return;
    if (locatedCard) {
      setSelectedIds([locatedCard.id]);
      setExpanded(current => new Set([...current, ...graph.revealed]));
      if (locatedCard.type === "workflowGroup") void canvas.current?.fitView({ ...fitViewOptions, nodes: [{ id: locatedCard.id }] });
      else centerCard(locatedCard.id, locatedCard.position, undefined, memberWidth(locatedCard));
    }
    setLocateId(null);
  }, [locateId, focusCardId, locatedCard, centerCard, graph.revealed]);

  useEffect(() => {
    if (props.selectedTicketId) setSelectedIds([props.selectedTicketId]);
  }, [props.selectedTicketId]);

  const editActions = useMemo<Pick<CanvasActions, "beginNodeEdit" | "updateNodeData" | "commitNodeEdit" | "requestConnectedNodeMenu">>(() => ({
    beginNodeEdit(cardId) {
      const card = live.current.nodes.get(cardId);
      if (!card || activeEdits.current.has(cardId)) return;
      const edit = { action: "edit-card" as const, cardId, base: { title: card.title, description: card.body }, changes: {} };
      if (card.kind === "spec") {
        if (card.spec) activeEdits.current.set(cardId, { ...edit, kind: "spec", spec: card.spec });
      } else activeEdits.current.set(cardId, { ...edit, kind: card.kind });
    },
    updateNodeData(cardId, patch) {
      if (live.current.groups.has(cardId)) {
        live.current.props.onEditGroup?.(cardId, {
          ...(typeof patch.title === "string" ? { title: patch.title } : {}),
          ...("description" in patch && typeof patch.description === "string" ? { description: patch.description } : {})
        });
        return;
      }
      const edit = activeEdits.current.get(cardId);
      if (!edit) return;
      if (typeof patch.title === "string") edit.changes.title = patch.title;
      if (typeof patch.body === "string") edit.changes.description = patch.body;
    },
    commitNodeEdit(cardId) {
      const edit = activeEdits.current.get(cardId);
      if (!edit) return;
      activeEdits.current.delete(cardId);
      if (edit.changes.title !== undefined) edit.changes.title = edit.changes.title.trim();
      for (const key of ["title", "description"] as const) if (edit.changes[key] === edit.base[key]) delete edit.changes[key];
      if (!Object.keys(edit.changes).length) return;
      setOptimistic(previous => ({ ...previous, [cardId]: edit }));
      const { onEdit } = live.current.props;
      void onEdit(edit).finally(() => {
        setOptimistic(previous => {
          if (previous[cardId] !== edit) return previous;
          const next = { ...previous };
          delete next[cardId];
          return next;
        });
      });
    },
    requestConnectedNodeMenu(nodeId, side, anchor) {
      setMenu({ id: nanoid(), nodeId, side, anchor, projectPath: live.current.props.projectPath });
    }
  }), []);
  const actions = useMemo<CanvasActions>(() => ({ ...parentActions, ...editActions, activeConnectedNodeMenu: menu,
    setNodeHover: () => {},
    fitGroup: id => { void canvas.current?.fitView({ ...fitViewOptions, nodes: [{ id }] }); },
    toggleGroup: id => {
      setCollapsed(current => {
        const next = new Set(current);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
      setSelectedIds([id]);
    },
    ungroupNode: id => live.current.props.onUngroup?.([id]),
    deleteNode: id => live.current.props.onRemoveAsset?.(id),
    replaceAsset: id => live.current.props.onReplaceAsset?.(id)
  }), [parentActions, editActions, menu]);
  useImperativeHandle(props.ref, () => ({
    fit: () => { void canvas.current?.fitView(fitViewOptions); },
    zoom: (zoom) => { void canvas.current?.zoomTo(zoom); },
    addChild: (anchor) => {
      const id = live.current.activeId;
      const activeCard = id ? live.current.nodes.get(id) : undefined;
      editActions.requestConnectedNodeMenu(id && activeCard && activeCard.kind !== "note" && activeCard.kind !== "spec" ? id : projectNodeId, "right", anchor);
    },
    locate: setLocateId
  }), [editActions]);
  const { features, issues, tickets, notes, assets } = props.snapshot;
  const cardCount = features.length + issues.length + tickets.length + (props.snapshot.specs?.length ?? 0) + (notes?.length ?? 0) + (assets?.length ?? 0);
  const previousCounts = useRef({ cards: cardCount, visible: nodes.length });
  useEffect(() => {
    const added = cardCount > previousCounts.current.cards && nodes.length > previousCounts.current.visible;
    previousCounts.current = { cards: cardCount, visible: nodes.length };
    if (!added || revealId) return;
    const frame = requestAnimationFrame(() => void canvas.current?.fitView(fitViewOptions));
    return () => cancelAnimationFrame(frame);
  }, [cardCount, nodes.length, revealId]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const positions = changes.flatMap(change => change.type === "position" && change.position ? [[change.id, change.position] as const] : []);
    const origin = dragOrigin.current;
    const groupDrag = origin?.group;
    const groupPosition = groupDrag ? positions.find(([id]) => id === origin.id)?.[1] : undefined;
    if (origin && groupDrag && groupPosition) {
      setMoved(current => ({ ...current, ...moveGroupPositions(groupDrag.members, origin.position, groupPosition) }));
    } else if (!groupDrag && positions.length) {
      setMoved(current => ({ ...current, ...Object.fromEntries(positions.filter(([id]) => !live.current.groups.has(id))) }));
    }
    const measured = changes.flatMap(change => change.type === "dimensions" && change.dimensions ? [[change.id, Math.round(change.dimensions.height)] as const] : []);
    if (measured.length) setHeights(current => measured.every(([id, value]) => current.get(id) === value) ? current : new Map([...current, ...measured]));
    const selectionChanges = changes.filter(change => change.type === "select");
    if (selectionChanges.length) setSelectedIds(current => {
      const next = new Set(current);
      for (const { id, selected } of selectionChanges) {
        if (selected) next.add(id);
        else next.delete(id);
      }
      return [...next];
    });
  }, []);

  function startDrag(node: Node) {
    const group = props.snapshot.groups?.find(group => group.id === node.id);
    if (!group) {
      dragOrigin.current = { id: node.id, position: node.position };
      return;
    }
    const members = projectWorkflowGroupDragPositions({ projectName: props.projectName, snapshot: props.snapshot, expanded, heights, focusCardId: revealId },
      group, graph, live.current.groups.get(node.id)?.data.frameMemberIds ?? [], moved);
    const previous = Object.fromEntries(Object.keys(members).map(id => [id, moved[id] ?? null]));
    dragOrigin.current = { id: node.id, position: node.position, group: { members, previous } };
  }

  const menuCard = menu && live.current.nodes.get(menu.nodeId);
  const menuOptions: ConnectedNodeMenuOption<AddOption>[] = [];
  if (menuCard && menuCard.kind !== "note" && menuCard.kind !== "spec") {
    if (menuCard.kind !== "ticket") {
      const kind = childKind[menuCard.kind];
      menuOptions.push({ kind, label: copy.add[kind], icon: cardIcon[kind] });
    }
    menuOptions.push({ kind: "note", label: copy.add.note, icon: cardIcon.note });
    if (menuCard.kind === "feature" || menuCard.kind === "issue") menuOptions.push({ kind: "spec", label: copy.add.spec, icon: cardIcon.spec });
    if (menuCard.kind === "project") menuOptions.push({ kind: "draft", label: copy.draft, icon: "tasks" });
  }
  return (
    <div ref={surface} className="workflow-tree-canvas" role="region" aria-label={copy.canvas}>
      <CanvasActionsProvider actions={actions}>
        <ReactFlowProvider>
          <CanvasFlowSurface workflow nodeTypesOverride={nodeTypes} panModeActive={Boolean(props.panModeActive)} nodes={renderNodes} edges={projected.edges}
            onNodesChange={onNodesChange}
            onNodeDragStart={(_, node) => startDrag(node)}
            onNodeDragStop={(_, node) => {
              const origin = dragOrigin.current;
              dragOrigin.current = null;
              if (!origin || origin.id !== node.id || (origin.position.x === node.position.x && origin.position.y === node.position.y)) return;
              if (origin.group) {
                const next = moveGroupPositions(origin.group.members, origin.position, node.position);
                savePositions(next);
                props.onMoveGroup?.(origin.group.previous, next);
              } else {
                saveNodePosition(node.id, node.position);
                props.onMoveCard?.(node.id, origin.position, node.position);
              }
            }}
            onInit={instance => { canvas.current = instance; props.onZoomChange?.(instance.getViewport().zoom); }}
            onMove={(_, viewport) => props.onZoomChange?.(viewport.zoom)}
            onPaneClick={() => setSelectedIds([])}
            fitView fitViewOptions={fitViewOptions} />
        </ReactFlowProvider>
        {menu && menuOptions.length > 0 && <ConnectedNodeMenu<AddOption> key={menu.id} request={menu} options={menuOptions} restoreFocusOnSelect={false} onClose={() => setMenu(null)} onSelect={(kind: AddOption) => {
          const parent = menu.nodeId;
          setMenu(null);
          if (kind === "draft") props.onDraft();
          else props.onAdd(kind, kind === "feature" ? undefined : parent);
        }} />}
      </CanvasActionsProvider>
    </div>
  );
}
