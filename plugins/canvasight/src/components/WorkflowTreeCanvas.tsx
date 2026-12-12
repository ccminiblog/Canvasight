import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import { nanoid } from "nanoid";
import { ReactFlowProvider, type Edge, type Node, type NodeChange, type NodeProps, type NodeTypes, type ReactFlowInstance, type XYPosition } from "@xyflow/react";
import type { ConnectedNodeMenuAnchor, ConnectedNodeMenuRequest, CanvasActions } from "../application/CanvasActionsContext";
import { CanvasActionsProvider, useCanvasActions } from "../application/CanvasActionsContext";
import type { Attachment, ScatterAssetNodeData, ScatterGroupNodeData, ScatterTaskNodeData } from "../../shared/types";
import { assetNodeWidth, groupHeaderHeight, groupMinHeight, groupMinWidth, groupPadding, taskNodeHeight, taskNodeHorizontalGap, taskNodeWidth } from "../domain/canvasGraph";
import { ticketProgress, type WorkflowCardKind, type WorkflowChange, type WorkflowSnapshot, type WorkflowTicket } from "../domain/projectWorkflow";
import { useI18n } from "../lib/i18n";
import { CanvasFlowSurface } from "./CanvasFlowSurface";
import { ConnectedNodeMenu, type ConnectedNodeMenuOption } from "./ConnectedNodeMenu";
import { AssetNode } from "./AssetNode";
import { GroupNode } from "./GroupNode";
import { TaskNode } from "./TaskNode";
import { Icon } from "./ui/icon";
import { IconButton } from "./ui/icon-button";
import "../styles/workflow-tree.css";

type CardKind = "project" | WorkflowCardKind;
type AddOption = WorkflowCardKind | "draft";
type EditCard = Extract<WorkflowChange, { action: "edit-card" }>;
const childKind = { project: "feature", feature: "issue", issue: "ticket" } as const;
const cardIcon = { project: "folder-open", feature: "flag", issue: "stack", ticket: "tasks", note: "notepad" } as const;
const projectNodeId = "workflow-project-root";
const fitViewOptions = { padding: 0.14, maxZoom: 1 };
const rowGap = 56;
const columnStride = taskNodeWidth + taskNodeHorizontalGap;
const labels = {
  zh: {
    project: "项目", feature: "功能", issue: "Issue", ticket: "Ticket", note: "补充说明",
    add: { feature: "新增功能", issue: "新增 Issue", ticket: "新增 Ticket", note: "新增补充说明" },
    draft: "AI 拆解", blocked: "受阻", waiting: "等待验收", criteria: "验收",
    complete: "已实现", canvas: "项目工作流树画布", missingCriteria: "请先填写验收条件",
    expand: "展开子卡", collapse: "折叠子卡", detail: "查看 Ticket 详情", start: "开始 Ticket",
    statuses: { todo: "未开始", in_progress: "开发中", in_review: "待验收", accepted: "已验收" }
  },
  en: {
    project: "Project", feature: "Feature", issue: "Issue", ticket: "Ticket", note: "Note",
    add: { feature: "Add feature", issue: "Add issue", ticket: "Add ticket", note: "Add note" },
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
type TreeGroupData = ScatterGroupNodeData & { memberCount: number; assetCount: number };
type TreeGroupNode = Node<TreeGroupData, "workflowGroup"> & { type: "workflowGroup" };

type GraphOptions = {
  projectName: string;
  snapshot: WorkflowSnapshot;
  expanded?: ReadonlySet<string>;
  heights?: ReadonlyMap<string, number>;
  focusCardId?: string | null;
  onToggle?: (nodeId: string) => void;
  onSelect?: (ticket: WorkflowTicket) => void;
  onStart?: (ticket: WorkflowTicket) => void;
  busy?: boolean;
};

type TreeProps = Pick<GraphOptions, "projectName" | "snapshot" | "onSelect" | "onStart" | "busy"> & {
  ref?: Ref<WorkflowTreeControls>;
  projectPath: string;
  onAdd: (kind: WorkflowCardKind, parentId?: string) => void;
  onEdit: (edit: EditCard) => Promise<void>;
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
  const blocked = data.ticket?.status === "todo" && Boolean(data.blockerTitles?.length);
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
      {data.ticket && <p className="workflow-native-criterion">
        <strong>{blocked ? copy.waiting : copy.criteria}</strong> {blocked ? data.blockerTitles?.join(" · ") : missingCriteria ? copy.missingCriteria : data.ticket.acceptance}
      </p>}
    </div>
  );
  return <TaskNode {...props} type="task" data={data} workflow={{ kind: data.kind, status, details,
    hasParent: data.hasParent, hasChild: data.hasChild, canAdd: data.kind !== "note", onTitleFocused: data.onTitleFocused,
    controls: data.ticket && <>
      {data.ticket.status === "todo" && <IconButton className="nodrag nopan" icon="play-1" filled={false} size="lg"
        aria-label={copy.start} title={blocked ? `${copy.waiting}: ${data.blockerTitles?.join(" · ")}` : missingCriteria ? copy.missingCriteria : copy.start}
        disabled={blocked || missingCriteria || data.busy} onClick={data.startTicket} />}
      <IconButton className="nodrag nopan" icon="dots-horizontal" filled={false} size="lg" aria-label={copy.detail} title={copy.detail} onClick={data.selectTicket} />
    </>
  }} />;
}

function WorkflowAssetNode({ data, ...props }: NodeProps<TreeAssetNode>) {
  return <AssetNode {...props} data={data} type="asset" workflow={{ canRemove: Boolean(data.canRemove), canReplace: Boolean(data.canReplace) }} />;
}

function WorkflowGroupNode({ data, ...props }: NodeProps<TreeGroupNode>) {
  return <GroupNode {...props} data={data} type="group" workflow={{ memberCount: data.memberCount, assetCount: data.assetCount }} />;
}

const nodeTypes = { workflowCard: WorkflowTreeNode, workflowAsset: WorkflowAssetNode, workflowGroup: WorkflowGroupNode } as NodeTypes;

export function projectWorkflowGraph({ projectName, snapshot, expanded, heights, focusCardId, onToggle, onSelect, onStart, busy }: GraphOptions) {
  const nodes: TreeMemberNode[] = [];
  const edges: Edge[] = [];
  type Branch = { id: string; kind: CardKind | "asset"; title: string; body: string; children: Branch[]; progress?: ReturnType<typeof ticketProgress>; ticket?: WorkflowTicket; asset?: Attachment };
  const assetsFor = (id: string): Branch[] => (snapshot.assets ?? []).filter(asset => asset.parentId === id).map(({ id: assetId, attachment }) => ({
    id: assetId, kind: "asset", title: attachment.originalName, body: "", asset: attachment, children: []
  }));
  const supplementalCards = (id: string): Branch[] => [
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
  const accepted = new Set(snapshot.tickets.filter(ticket => ticket.status === "accepted").map(ticket => ticket.id));
  const ticketTitles = new Map(snapshot.tickets.map(ticket => [ticket.id, ticket.title]));
  const spanById = new Map<string, number>();
  const height = (branch: Branch) => heights?.get(branch.id) ?? taskNodeHeight;

  function pathToFocusedCard(branch: Branch): Branch[] | undefined {
    if (branch.id === focusCardId) return [branch];
    for (const child of branch.children) {
      const path = pathToFocusedCard(child);
      if (path) return [branch, ...path];
    }
  }

  const focusPath = focusCardId ? pathToFocusedCard(root) : undefined;
  const revealed = new Set(focusPath?.slice(1, -1).map(branch => branch.id));
  if (focusPath && focusPath[1]?.kind !== "feature") revealed.add("root-notes");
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
        progress: branch.progress, ticket, blockerTitles: ticket?.dependsOn.filter(dep => !accepted.has(dep)).map(dep => ticketTitles.get(dep) ?? dep),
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
  return { nodes, edges, revealed };
}

const memberWidth = (node: TreeMemberNode) => node.type === "workflowAsset" ? assetNodeWidth : taskNodeWidth;

export function projectWorkflowGroups(snapshot: WorkflowSnapshot, nodes: TreeMemberNode[], heights: ReadonlyMap<string, number>): TreeGroupNode[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const assetIds = new Set((snapshot.assets ?? []).map(asset => asset.id));
  return (snapshot.groups ?? []).flatMap(group => {
    const members = group.memberIds.flatMap(id => byId.get(id) ?? []);
    if (!members.length) return [];
    const left = Math.min(...members.map(node => node.position.x)) - groupPadding;
    const top = Math.min(...members.map(node => node.position.y)) - groupPadding - groupHeaderHeight;
    const right = Math.max(...members.map(node => node.position.x + memberWidth(node))) + groupPadding;
    const bottom = Math.max(...members.map(node => node.position.y + (heights.get(node.id) ?? taskNodeHeight))) + groupPadding;
    return [{ id: group.id, type: "workflowGroup", position: { x: left, y: top }, ariaLabel: group.title,
      connectable: false, selectable: true, draggable: false, zIndex: 0,
      style: { width: Math.max(groupMinWidth, right - left), height: Math.max(groupMinHeight, bottom - top) },
      data: { title: group.title, description: group.description, memberCount: group.memberIds.length,
        assetCount: group.memberIds.filter(id => assetIds.has(id)).length } }];
  });
}

function newCardPosition(node: TreeMemberNode, parent: TreeMemberNode, nodes: TreeMemberNode[], heights: ReadonlyMap<string, number>): XYPosition {
  const height = heights.get(node.id) ?? taskNodeHeight;
  const { y } = parent.position;
  const x = parent.position.x + columnStride;
  const occupied = nodes.filter(other => other.id !== node.id && Math.abs(other.position.x - x) < taskNodeWidth + rowGap)
    .map(other => ({ top: other.position.y - height - rowGap, bottom: other.position.y + (heights.get(other.id) ?? taskNodeHeight) + rowGap }));
  const candidates = [y, ...occupied.flatMap(({ top, bottom }) => [top, bottom])];
  candidates.sort((a, b) => Math.abs(a - y) - Math.abs(b - y));
  return { x, y: candidates.find(position => occupied.every(({ top, bottom }) => position <= top || position >= bottom)) ?? node.position.y };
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

export function WorkflowTreeCanvas(props: TreeProps) {
  const parentActions = useCanvasActions();
  const { language } = useI18n();
  const copy = labels[language];
  const canvas = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const surface = useRef<HTMLDivElement>(null);
  const storageKey = `canvasight.workflow-tree.positions:${props.projectPath}`;
  const [moved, setMoved] = useState(() => readNodePositions(storageKey));
  const [heights, setHeights] = useState(new Map<string, number>());
  const [expanded, setExpanded] = useState(new Set<string>());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [locateId, setLocateId] = useState<string | null>(null);
  const [menu, setMenu] = useState<ConnectedNodeMenuRequest | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, EditCard>>({});
  const activeEdits = useRef(new Map<string, EditCard>());
  const reportedSelection = useRef<string[]>([]);
  const dragOrigin = useRef<{ id: string; position: XYPosition } | null>(null);
  const live = useRef({ props, nodes: new Map<string, TreeCardData>(), groups: new Map<string, TreeGroupNode>(), activeId: null as string | null });

  const saveNodePosition = useCallback((id: string, position: XYPosition) => {
    setMoved(current => {
      const next = { ...current, [id]: position };
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // A disabled browser store leaves the current layout in memory.
      }
      return next;
    });
  }, [storageKey]);

  const toggle = useCallback((id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const { focusCardId, onFocusHandled, positionRestore } = props;
  const revealId = focusCardId ?? locateId;
  const graph = useMemo(() => projectWorkflowGraph({ projectName: props.projectName, snapshot: props.snapshot, expanded, heights,
    focusCardId: revealId, onToggle: toggle, onSelect: props.onSelect, onStart: props.onStart, busy: props.busy }),
  [props.projectName, props.snapshot, props.onSelect, props.onStart, props.busy, expanded, heights, revealId, toggle]);
  const positionedNodes = useMemo(() => graph.nodes.map(node => moved[node.id] ? { ...node, position: moved[node.id] } : node), [graph.nodes, moved]);
  const focusedCard = positionedNodes.find(node => node.id === focusCardId);
  const focusParent = positionedNodes.find(node => node.id === graph.edges.find(edge => edge.target === focusCardId)?.source);
  const focusPosition = useMemo(() => focusedCard && focusParent && !moved[focusedCard.id]
    ? newCardPosition(focusedCard, focusParent, positionedNodes, heights) : null, [focusedCard, focusParent, positionedNodes, heights, moved]);
  const groups = useMemo(() => projectWorkflowGroups(props.snapshot, positionedNodes, heights), [props.snapshot, positionedNodes, heights]);
  const locatedCard = !focusedCard ? [...positionedNodes, ...groups].find(node => node.id === locateId) : undefined;
  const visibleSelection = useMemo(() => {
    const forced = focusedCard?.id ?? locatedCard?.id;
    if (forced) return [forced];
    const visible = new Set([...positionedNodes, ...groups].map(node => node.id));
    return selectedIds.filter(id => visible.has(id));
  }, [focusedCard?.id, locatedCard?.id, selectedIds, positionedNodes, groups]);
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
  const renderNodes = useMemo(() => [
    ...groups.map(group => ({ ...group, selected: selection.has(group.id) })), ...nodes
  ], [groups, nodes, selection]);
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
      activeEdits.current.set(cardId, { action: "edit-card", kind: card.kind, cardId, base: { title: card.title, description: card.body }, changes: {} });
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
      editActions.requestConnectedNodeMenu(id && activeCard && activeCard.kind !== "note" ? id : projectNodeId, "right", anchor);
    },
    locate: setLocateId
  }), [editActions]);
  const visibleCount = useRef(nodes.length);
  useEffect(() => {
    const added = nodes.length > visibleCount.current;
    visibleCount.current = nodes.length;
    if (!added || revealId) return;
    const frame = requestAnimationFrame(() => void canvas.current?.fitView(fitViewOptions));
    return () => cancelAnimationFrame(frame);
  }, [nodes.length, revealId]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const positions = changes.flatMap(change => change.type === "position" && change.position ? [[change.id, change.position] as const] : []);
    if (positions.length) setMoved(current => ({ ...current, ...Object.fromEntries(positions) }));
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

  const menuCard = menu && live.current.nodes.get(menu.nodeId);
  const menuOptions: ConnectedNodeMenuOption<AddOption>[] = [];
  if (menuCard && menuCard.kind !== "note") {
    if (menuCard.kind !== "ticket") {
      const kind = childKind[menuCard.kind];
      menuOptions.push({ kind, label: copy.add[kind], icon: cardIcon[kind] });
    }
    menuOptions.push({ kind: "note", label: copy.add.note, icon: cardIcon.note });
    if (menuCard.kind === "project") menuOptions.push({ kind: "draft", label: copy.draft, icon: "tasks" });
  }
  return (
    <div ref={surface} className="workflow-tree-canvas" role="region" aria-label={copy.canvas}>
      <CanvasActionsProvider actions={actions}>
        <ReactFlowProvider>
          <CanvasFlowSurface workflow nodeTypesOverride={nodeTypes} panModeActive={Boolean(props.panModeActive)} nodes={renderNodes} edges={graph.edges}
            onNodesChange={onNodesChange}
            onNodeDragStart={(_, node) => { dragOrigin.current = { id: node.id, position: node.position }; }}
            onNodeDragStop={(_, node) => {
              const origin = dragOrigin.current;
              dragOrigin.current = null;
              if (!origin || origin.id !== node.id || (origin.position.x === node.position.x && origin.position.y === node.position.y)) return;
              saveNodePosition(node.id, node.position);
              props.onMoveCard?.(node.id, origin.position, node.position);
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
