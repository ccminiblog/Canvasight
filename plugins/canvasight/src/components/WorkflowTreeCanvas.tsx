import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { nanoid } from "nanoid";
import { ReactFlowProvider, type Edge, type Node, type NodeChange, type NodeProps, type NodeTypes, type ReactFlowInstance, type XYPosition } from "@xyflow/react";
import type { ConnectedNodeMenuRequest, CanvasActions } from "../application/CanvasActionsContext";
import { CanvasActionsProvider, useCanvasActions } from "../application/CanvasActionsContext";
import type { ScatterTaskNodeData } from "../../shared/types";
import { taskNodeHeight, taskNodeHorizontalGap, taskNodeWidth } from "../domain/canvasGraph";
import { ticketProgress, type WorkflowCardKind, type WorkflowCardText, type WorkflowChange, type WorkflowSnapshot, type WorkflowTicket } from "../domain/projectWorkflow";
import { useI18n } from "../lib/i18n";
import { CanvasFlowSurface } from "./CanvasFlowSurface";
import { ConnectedNodeMenu, type ConnectedNodeMenuOption } from "./ConnectedNodeMenu";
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
const labels = {
  zh: {
    project: "项目", feature: "功能", issue: "Issue", ticket: "Ticket", note: "补充说明",
    add: { feature: "新增功能", issue: "新增 Issue", ticket: "新增 Ticket", note: "新增补充说明" },
    draft: "AI 拆解", blocked: "受阻", waiting: "等待验收", criteria: "验收",
    complete: "已实现", fit: "适应画布", zoomIn: "放大", zoomOut: "缩小", canvas: "项目工作流树画布",
    expand: "展开子卡", collapse: "折叠子卡", detail: "查看 Ticket 详情", start: "开始 Ticket",
    statuses: { todo: "未开始", in_progress: "开发中", in_review: "待验收", accepted: "已验收" }
  },
  en: {
    project: "Project", feature: "Feature", issue: "Issue", ticket: "Ticket", note: "Note",
    add: { feature: "Add feature", issue: "Add issue", ticket: "Add ticket", note: "Add note" },
    draft: "AI draft", blocked: "Blocked", waiting: "Waiting for acceptance", criteria: "Acceptance",
    complete: "Implemented", fit: "Fit canvas", zoomIn: "Zoom in", zoomOut: "Zoom out", canvas: "Project workflow tree canvas",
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
};
type TreeFlowNode = Node<TreeCardData, "workflowCard">;

type GraphOptions = {
  projectName: string;
  snapshot: WorkflowSnapshot;
  expanded?: ReadonlySet<string>;
  heights?: ReadonlyMap<string, number>;
  onToggle?: (nodeId: string) => void;
  onSelect?: (ticket: WorkflowTicket) => void;
  onStart?: (ticket: WorkflowTicket) => void;
  busy?: boolean;
};

type TreeProps = Pick<GraphOptions, "projectName" | "snapshot" | "onSelect" | "onStart" | "busy"> & {
  projectPath: string;
  onAdd: (kind: WorkflowCardKind, parentId?: string) => void;
  onEdit: (edit: EditCard) => Promise<void>;
  onDraft: () => void;
  selectedTicketId?: string | null;
};

function WorkflowTreeNode({ data, ...props }: NodeProps<TreeFlowNode>) {
  const { language } = useI18n();
  const copy = labels[language];
  const blocked = data.ticket?.status === "todo" && Boolean(data.blockerTitles?.length);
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
        <strong>{blocked ? copy.waiting : copy.criteria}</strong> {blocked ? data.blockerTitles?.join(" · ") : data.ticket.acceptance}
      </p>}
    </div>
  );
  return <TaskNode {...props} type="task" data={data} workflow={{ kind: data.kind, status, details,
    hasParent: data.hasParent, hasChild: data.hasChild, canAdd: data.kind !== "note",
    controls: data.ticket && <>
      {data.ticket.status === "todo" && <IconButton className="nodrag nopan" icon="play-1" filled={false} size="lg"
        aria-label={copy.start} title={blocked ? `${copy.waiting}: ${data.blockerTitles?.join(" · ")}` : copy.start}
        disabled={blocked || data.busy} onClick={data.startTicket} />}
      <IconButton className="nodrag nopan" icon="dots-horizontal" filled={false} size="lg" aria-label={copy.detail} title={copy.detail} onClick={data.selectTicket} />
    </>
  }} />;
}

const nodeTypes = { workflowCard: WorkflowTreeNode } as NodeTypes;

export function projectWorkflowGraph({ projectName, snapshot, expanded, heights, onToggle, onSelect, onStart, busy }: GraphOptions) {
  const nodes: TreeFlowNode[] = [];
  const edges: Edge[] = [];
  type Branch = { id: string; kind: CardKind; title: string; body: string; children: Branch[]; progress?: ReturnType<typeof ticketProgress>; ticket?: WorkflowTicket };
  const notesFor = (id: string): Branch[] => (snapshot.notes ?? []).filter((note) => note.parentId === id).map(note => ({
    id: note.id, kind: "note", title: note.title, body: note.description, children: []
  }));
  const features = snapshot.features.map((feature): Branch => {
    const issues = snapshot.issues.filter((issue) => issue.featureId === feature.id);
    const issueIds = new Set(issues.map((issue) => issue.id));
    const progress = ticketProgress(snapshot.tickets.filter((ticket) => issueIds.has(ticket.issueId)));
    const children = issues.map((issue): Branch => {
      const tickets = snapshot.tickets.filter((ticket) => ticket.issueId === issue.id);
      return { id: issue.id, kind: "issue", title: issue.title, body: issue.description,
        progress: ticketProgress(tickets), children: [...tickets.map((ticket): Branch => ({
          id: ticket.id, kind: "ticket", title: ticket.title, body: ticket.description, ticket, children: notesFor(ticket.id)
        })), ...notesFor(issue.id)] };
    });
    progress.complete = children.length > 0 && children.every((issue) => issue.progress?.complete);
    return { id: feature.id, kind: "feature", title: feature.title, body: feature.description, progress, children: [...children, ...notesFor(feature.id)] };
  });
  const progress = ticketProgress(snapshot.tickets);
  progress.complete = features.length > 0 && features.every(feature => feature.progress?.complete);
  const root: Branch = { id: projectNodeId, kind: "project", title: snapshot.project?.title ?? projectName, body: snapshot.project?.description ?? "",
    progress, children: [...features, ...notesFor(projectNodeId)] };
  const accepted = new Set(snapshot.tickets.filter(ticket => ticket.status === "accepted").map(ticket => ticket.id));
  const ticketTitles = new Map(snapshot.tickets.map(ticket => [ticket.id, ticket.title]));
  const rowGap = 56;
  const spanById = new Map<string, number>();
  const height = (branch: Branch) => heights?.get(branch.id) ?? taskNodeHeight;
  const isExpanded = (branch: Branch) => branch.kind === "project" || Boolean(expanded?.has(branch.id));
  const childrenOf = (branch: Branch) => !isExpanded(branch) ? [] : branch.kind === "project" && !expanded?.has("root-notes")
    ? branch.children.filter(child => child.kind === "feature") : branch.children;

  function measure(branch: Branch): number {
    const children = childrenOf(branch);
    const span = Math.max(height(branch), children.reduce((sum, child) => sum + measure(child), 0) + rowGap * Math.max(0, children.length - 1));
    spanById.set(branch.id, span);
    return span;
  }

  function place(branch: Branch, depth: number, start: number) {
    const { id, title, body, kind, ticket } = branch;
    const span = spanById.get(id) ?? height(branch);
    const shown = childrenOf(branch);
    const isRoot = kind === "project";
    const allChildCount = branch.children.length;
    const count = isRoot ? branch.children.filter(child => child.kind === "note").length : allChildCount;
    nodes.push({ id, type: "workflowCard", connectable: false, selectable: true, ariaLabel: title,
      position: { x: depth * (taskNodeWidth + taskNodeHorizontalGap), y: start + (span - height(branch)) / 2 },
      data: {
        kind, title, body, hasParent: depth > 0, hasChild: shown.length > 0, childCount: count, expanded: isRoot ? Boolean(expanded?.has("root-notes")) : isExpanded(branch),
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
  return { nodes, edges };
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
  const storageKey = `canvasight.workflow-tree.positions:${props.projectPath}`;
  const [moved, setMoved] = useState(() => readNodePositions(storageKey));
  const [heights, setHeights] = useState(new Map<string, number>());
  const [expanded, setExpanded] = useState(new Set<string>());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [menu, setMenu] = useState<ConnectedNodeMenuRequest | null>(null);
  const [optimistic, setOptimistic] = useState<Record<string, EditCard>>({});
  const activeEdits = useRef(new Map<string, EditCard>());
  const live = useRef({ props, nodes: new Map<string, TreeCardData>() });

  const toggle = useCallback((id: string) => setExpanded(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);
  const graph = useMemo(() => projectWorkflowGraph({ projectName: props.projectName, snapshot: props.snapshot, expanded, heights, onToggle: toggle,
    onSelect: props.onSelect, onStart: props.onStart, busy: props.busy }), [props.projectName, props.snapshot, props.onSelect, props.onStart, props.busy, expanded, heights, toggle]);
  const nodes = useMemo(() => graph.nodes.map(node => {
    const local = optimistic[node.id]?.changes;
    return { ...node, position: moved[node.id] ?? node.position, selected: node.id === selectedId || node.id === props.selectedTicketId,
      data: local ? { ...node.data, title: local.title ?? node.data.title, body: local.description ?? node.data.body } : node.data };
  }), [graph.nodes, moved, optimistic, selectedId, props.selectedTicketId]);
  live.current = { props, nodes: new Map(nodes.map(node => [node.id, node.data])) };

  const editActions = useMemo<Pick<CanvasActions, "beginNodeEdit" | "updateNodeData" | "commitNodeEdit" | "requestConnectedNodeMenu">>(() => ({
    beginNodeEdit(cardId) {
      const card = live.current.nodes.get(cardId);
      if (!card || activeEdits.current.has(cardId)) return;
      activeEdits.current.set(cardId, { action: "edit-card", kind: card.kind, cardId, base: { title: card.title, description: card.body }, changes: {} });
    },
    updateNodeData(cardId, patch) {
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
  const actions = useMemo<CanvasActions>(() => ({ ...parentActions, ...editActions, activeConnectedNodeMenu: menu, setNodeHover: () => {} }), [parentActions, editActions, menu]);
  const visibleCount = useRef(nodes.length);
  useEffect(() => {
    const added = nodes.length > visibleCount.current;
    visibleCount.current = nodes.length;
    if (!added) return;
    const frame = requestAnimationFrame(() => void canvas.current?.fitView(fitViewOptions));
    return () => cancelAnimationFrame(frame);
  }, [nodes.length]);

  const previousCounts = useRef({ features: props.snapshot.features.length, issues: props.snapshot.issues.length, tickets: props.snapshot.tickets.length, notes: props.snapshot.notes?.length ?? 0 });
  useEffect(() => {
    const previous = previousCounts.current;
    const next = { features: props.snapshot.features.length, issues: props.snapshot.issues.length, tickets: props.snapshot.tickets.length, notes: props.snapshot.notes?.length ?? 0 };
    previousCounts.current = next;
    const reveal = new Set(props.snapshot.issues.slice(previous.issues).map(issue => issue.featureId));
    for (const ticket of props.snapshot.tickets.slice(previous.tickets)) reveal.add(ticket.issueId);
    for (const note of (props.snapshot.notes ?? []).slice(previous.notes)) reveal.add(note.parentId === projectNodeId ? "root-notes" : note.parentId);
    if (reveal.size) setExpanded(current => new Set([...current, ...reveal]));
  }, [props.snapshot]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const positions = changes.flatMap(change => change.type === "position" && change.position ? [[change.id, change.position] as const] : []);
    if (positions.length) setMoved(current => ({ ...current, ...Object.fromEntries(positions) }));
    const measured = changes.flatMap(change => change.type === "dimensions" && change.dimensions ? [[change.id, Math.round(change.dimensions.height)] as const] : []);
    if (measured.length) setHeights(current => measured.every(([id, value]) => current.get(id) === value) ? current : new Map([...current, ...measured]));
    const selected = changes.find(change => change.type === "select" && change.selected);
    if (selected?.type === "select") setSelectedId(selected.id);
  }, []);

  function saveNodePosition(node: Node) {
    const next = { ...moved, [node.id]: node.position };
    setMoved(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // A disabled browser store leaves the current layout in memory.
    }
  }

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
    <div className="workflow-tree-canvas" role="region" aria-label={copy.canvas}>
      <CanvasActionsProvider actions={actions}>
        <ReactFlowProvider>
          <CanvasFlowSurface workflow nodeTypesOverride={nodeTypes} panModeActive={false} nodes={nodes} edges={graph.edges}
            onNodesChange={onNodesChange} onNodeDragStop={(_, node) => saveNodePosition(node)}
            onInit={instance => { canvas.current = instance; }} onNodeClick={(_, node) => setSelectedId(node.id)} onPaneClick={() => setSelectedId(null)}
            fitView fitViewOptions={fitViewOptions} />
        </ReactFlowProvider>
        {menu && menuOptions.length > 0 && <ConnectedNodeMenu<AddOption> key={menu.id} request={menu} options={menuOptions} restoreFocusOnSelect={false} onClose={() => setMenu(null)} onSelect={(kind: AddOption) => {
          const parent = menu.nodeId;
          setMenu(null);
          if (kind === "draft") props.onDraft();
          else props.onAdd(kind, kind === "feature" ? undefined : parent);
        }} />}
      </CanvasActionsProvider>
      <div className="workflow-tree-canvas-controls" role="group" aria-label={copy.fit}>
        <button type="button" onClick={() => void canvas.current?.zoomOut()} title={copy.zoomOut} aria-label={copy.zoomOut}>−</button>
        <button type="button" onClick={() => void canvas.current?.fitView(fitViewOptions)}>{copy.fit}</button>
        <button type="button" onClick={() => void canvas.current?.zoomIn()} title={copy.zoomIn} aria-label={copy.zoomIn}>+</button>
      </div>
    </div>
  );
}
