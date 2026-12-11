import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Handle,
  MarkerType,
  Position,
  ReactFlowProvider,
  type Edge,
  type Node,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type ReactFlowInstance,
  type XYPosition
} from "@xyflow/react";
import { ticketProgress, type TicketStatus, type WorkflowCardKind, type WorkflowSnapshot, type WorkflowTicket } from "../domain/projectWorkflow";
import { useI18n } from "../lib/i18n";
import { CanvasFlowSurface } from "./CanvasFlowSurface";
import { Icon } from "./ui/icon";
import "../styles/workflow-tree.css";

type CardKind = "project" | WorkflowCardKind;

const cardDimensions = {
  project: { width: 254, height: 153 },
  feature: { width: 238, height: 145 },
  issue: { width: 228, height: 129 },
  ticket: { width: 254, height: 131 }
} satisfies Record<CardKind, CSSProperties>;
const nodeType = { project: "workflowProject", feature: "workflowFeature", issue: "workflowIssue", ticket: "workflowTicket" } as const;
const childType = { project: "feature", feature: "issue", issue: "ticket" } as const;
const cardIcon = { project: "folder-open", feature: "flag", issue: "stack", ticket: "tasks" } as const;
const layerX = [0, 340, 664, 978];
const rowGap = 42;
const projectNodeId = "workflow-project-root";
const fitViewOptions = { padding: 0.16, maxZoom: 1 };
const copy = {
  zh: {
    project: "项目", feature: "功能", issue: "Issue", ticket: "Ticket",
    add: { feature: "新增功能", issue: "新增 Issue", ticket: "新增 Ticket" },
    draft: "AI 拆解", features: "项功能", issues: "个 Issue", tickets: "张 Ticket",
    accepted: "已验收", complete: "已实现", blocked: "受阻", waiting: "等待验收",
    criteria: "验收", fit: "适应画布", zoomIn: "放大", zoomOut: "缩小", canvas: "项目工作流树画布",
    statuses: { todo: "未开始", in_progress: "开发中", in_review: "待验收", accepted: "已验收" }
  },
  en: {
    project: "Project", feature: "Feature", issue: "Issue", ticket: "Ticket",
    add: { feature: "Add feature", issue: "Add issue", ticket: "Add ticket" },
    draft: "AI draft", features: "features", issues: "issues", tickets: "tickets",
    accepted: "accepted", complete: "Implemented", blocked: "Blocked", waiting: "Waiting for acceptance",
    criteria: "Acceptance", fit: "Fit canvas", zoomIn: "Zoom in", zoomOut: "Zoom out", canvas: "Project workflow tree canvas",
    statuses: { todo: "To do", in_progress: "In progress", in_review: "In review", accepted: "Accepted" }
  }
};

type BranchData = {
  kind: Exclude<CardKind, "ticket">;
  title: string;
  description?: string;
  childCount: number;
  progress: ReturnType<typeof ticketProgress>;
  add: () => void;
  draft?: () => void;
};
type TicketData = {
  kind: "ticket";
  title: string;
  status: TicketStatus;
  acceptance: string;
  blockerTitles: string[];
  selected: boolean;
  select: () => void;
};
type TreeCardData = BranchData | TicketData;
type TreeFlowNode = Node<TreeCardData, (typeof nodeType)[CardKind]>;

interface WorkflowTreeCanvasProps {
  projectName: string;
  snapshot: WorkflowSnapshot;
  onAdd: (kind: WorkflowCardKind, parentId?: string) => void;
  onSelect: (ticket: WorkflowTicket) => void;
  onDraft?: () => void;
  selectedTicketId?: string | null;
}

function WorkflowTreeNode({ data }: NodeProps<TreeFlowNode>) {
  const { language } = useI18n();
  const labels = copy[language];
  const cardClass = `workflow-tree-node workflow-tree-node--${data.kind}`;
  if (data.kind === "ticket") {
    const blocked = data.status === "todo" && data.blockerTitles.length > 0;
    const style = blocked ? "blocked" : data.status;
    const status = blocked ? labels.blocked : labels.statuses[data.status];
    return (
      <>
        <Handle type="target" position={Position.Left} isConnectable={false} className="workflow-tree-handle" />
        <article className={`${cardClass}${data.selected ? " is-current" : ""}`} data-workflow-kind="ticket" data-workflow-status={style}>
          <div className="workflow-tree-node-meta">
            <span className="workflow-tree-node-kind"><Icon name={cardIcon.ticket} size={14} />{labels.ticket}</span>
            <span className={`workflow-tree-ticket-state workflow-tree-ticket-state--${style}`}>{status}</span>
          </div>
          <button type="button" className="workflow-tree-node-title workflow-tree-ticket-title nodrag nopan"
            onClick={data.select} title={data.title} aria-pressed={data.selected}>{data.title}</button>
          <p className="workflow-tree-ticket-detail" title={blocked ? data.blockerTitles.join(" · ") : data.acceptance}>
            <span>{blocked ? labels.waiting : labels.criteria}</span> {blocked ? data.blockerTitles.join(" · ") : data.acceptance}
          </p>
        </article>
      </>
    );
  }

  const next = childType[data.kind];
  const countLabel = data.kind === "project" ? labels.features : data.kind === "feature" ? labels.issues : labels.tickets;
  const { accepted, total, complete, started } = data.progress;
  const progressText = `${accepted}/${total} ${labels.accepted}`;
  const progressStatus = complete ? labels.complete : started ? labels.statuses.in_progress : labels.statuses.todo;
  return (
    <>
      {data.kind !== "project" && <Handle type="target" position={Position.Left} isConnectable={false} className="workflow-tree-handle" />}
      <Handle type="source" position={Position.Right} isConnectable={false} className="workflow-tree-handle" />
      <article className={cardClass} data-workflow-kind={data.kind}>
        <div className="workflow-tree-node-meta">
          <span className="workflow-tree-node-kind"><Icon name={cardIcon[data.kind]} size={15} />{labels[data.kind]}</span>
          <span className="workflow-tree-node-count">{data.childCount} {countLabel}</span>
        </div>
        <h3 className="workflow-tree-node-title" title={data.title}>{data.title}</h3>
        {data.description && <p className="workflow-tree-node-description" title={data.description}>{data.description}</p>}
        {data.kind === "project" && <progress className="workflow-tree-meter" value={accepted} max={total || 1} aria-label={progressText} />}
        <div className="workflow-tree-node-footer">
          <span className={complete ? "workflow-tree-node-progress is-complete" : "workflow-tree-node-progress"} title={progressText}>
            {progressStatus} · {accepted}/{total}
          </span>
          <div className="workflow-tree-node-actions">
            {data.draft && <button type="button" className="workflow-tree-node-action nodrag nopan" onClick={data.draft}>{labels.draft}</button>}
            <button type="button" className="workflow-tree-node-action workflow-tree-add nodrag nopan" onClick={data.add}
              aria-label={labels.add[next]} title={labels.add[next]}><Icon name="plus" size={14} />{labels.add[next]}</button>
          </div>
        </div>
      </article>
    </>
  );
}

export const workflowTreeNodeTypes = {
  workflowProject: WorkflowTreeNode,
  workflowFeature: WorkflowTreeNode,
  workflowIssue: WorkflowTreeNode,
  workflowTicket: WorkflowTreeNode
} as NodeTypes;

export function projectWorkflowGraph({ projectName, snapshot, onAdd, onSelect, onDraft, selectedTicketId }: WorkflowTreeCanvasProps) {
  type Branch = { id: string; data: TreeCardData; children: Branch[] };
  const ticketsByIssue = new Map<string, WorkflowTicket[]>();
  const ticketsById = new Map<string, WorkflowTicket>();
  const issuesByFeature = new Map<string, WorkflowSnapshot["issues"]>();
  for (const ticket of snapshot.tickets) {
    const tickets = ticketsByIssue.get(ticket.issueId) ?? [];
    tickets.push(ticket);
    ticketsByIssue.set(ticket.issueId, tickets);
    ticketsById.set(ticket.id, ticket);
  }
  for (const issue of snapshot.issues) {
    const issues = issuesByFeature.get(issue.featureId) ?? [];
    issues.push(issue);
    issuesByFeature.set(issue.featureId, issues);
  }
  const root: Branch = {
    id: projectNodeId,
    data: {
      kind: "project", title: projectName, childCount: snapshot.features.length,
      progress: ticketProgress(snapshot.tickets), add: () => onAdd("feature"), draft: onDraft
    },
    children: snapshot.features.map((feature) => {
      const issues = issuesByFeature.get(feature.id) ?? [];
      const tickets = issues.flatMap((issue) => ticketsByIssue.get(issue.id) ?? []);
      return {
        id: feature.id,
        data: { kind: "feature", title: feature.title, description: feature.description, childCount: issues.length,
          progress: ticketProgress(tickets), add: () => onAdd("issue", feature.id) },
        children: issues.map((issue) => {
          const children = ticketsByIssue.get(issue.id) ?? [];
          return {
            id: issue.id,
            data: { kind: "issue", title: issue.title, description: issue.description, childCount: children.length,
              progress: ticketProgress(children), add: () => onAdd("ticket", issue.id) },
            children: children.map((ticket) => ({
              id: ticket.id,
              data: {
                kind: "ticket", title: ticket.title, status: ticket.status, acceptance: ticket.acceptance,
                blockerTitles: ticket.dependsOn.filter((id) => ticketsById.get(id)?.status !== "accepted")
                  .map((id) => ticketsById.get(id)?.title ?? id),
                selected: selectedTicketId === ticket.id,
                select: () => onSelect(ticket)
              },
              children: []
            }))
          };
        })
      };
    })
  };
  const nodes: TreeFlowNode[] = [];
  const edges: Edge[] = [];
  const spans = new Map<string, number>();

  function measure(branch: Branch): number {
    const childrenSpan = branch.children.reduce((sum, child) => sum + measure(child), 0);
    if (branch.data.kind !== "ticket") {
      branch.data.progress.complete = branch.children.length > 0 && branch.children.every(({ data }) =>
        data.kind === "ticket" ? data.status === "accepted" : data.progress.complete
      );
    }
    const span = Math.max(cardDimensions[branch.data.kind].height,
      childrenSpan + rowGap * Math.max(0, branch.children.length - 1));
    spans.set(branch.id, span);
    return span;
  }

  function place(branch: Branch, depth: number, start: number) {
    const dimensions = cardDimensions[branch.data.kind];
    const span = spans.get(branch.id)!;
    nodes.push({
      id: branch.id, type: nodeType[branch.data.kind], data: branch.data,
      position: { x: layerX[depth], y: start + (span - dimensions.height) / 2 },
      style: dimensions, selectable: false, connectable: false
    });
    let nextY = start;
    for (const child of branch.children) {
      edges.push({
        id: `workflow-lineage-${child.id}`, source: branch.id, target: child.id, type: "smoothstep", selectable: false,
        markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: "var(--color-border-connecting)" },
        className: "workflow-lineage-edge"
      });
      place(child, depth + 1, nextY);
      nextY += spans.get(child.id)! + rowGap;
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
    return Object.fromEntries(Object.entries(raw).filter(([, position]) =>
      position && Number.isFinite(position.x) && Number.isFinite(position.y)
    ));
  } catch {
    return {};
  }
}

export function WorkflowTreeCanvas(props: WorkflowTreeCanvasProps & { projectPath: string }) {
  const { projectName, snapshot, onAdd, onDraft, onSelect, selectedTicketId } = props;
  const { language } = useI18n();
  const labels = copy[language];
  const canvas = useRef<ReactFlowInstance<Node, Edge> | null>(null);
  const storageKey = `canvasight.workflow-tree.positions:${props.projectPath}`;
  const [moved, setMoved] = useState(() => readNodePositions(storageKey));
  const graph = useMemo(() => projectWorkflowGraph({ projectName, snapshot, onAdd, onDraft, onSelect, selectedTicketId }),
    [onAdd, onDraft, onSelect, projectName, selectedTicketId, snapshot]);
  const nodes = useMemo(() => graph.nodes.map((node) => moved[node.id] ? { ...node, position: moved[node.id] } : node), [graph.nodes, moved]);
  const visibleCount = useRef(nodes.length);
  useEffect(() => {
    const added = nodes.length > visibleCount.current;
    visibleCount.current = nodes.length;
    if (!added) return;
    const frame = requestAnimationFrame(() => void canvas.current?.fitView(fitViewOptions));
    return () => cancelAnimationFrame(frame);
  }, [nodes.length]);
  const onNodesChange = useCallback((changes: NodeChange[]) => {
    const positions = changes.flatMap((change) => change.type === "position" && change.position ? [[change.id, change.position] as const] : []);
    if (positions.length) setMoved((current) => ({ ...current, ...Object.fromEntries(positions) }));
  }, []);

  function saveNodePosition(node: Node) {
    const next = { ...moved, [node.id]: node.position };
    setMoved(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Storage can be disabled in a browser or widget. Keep the current layout in memory.
    }
  }

  return (
    <div className="workflow-tree-canvas" role="region" aria-label={labels.canvas}>
      <ReactFlowProvider>
        <CanvasFlowSurface workflow nodeTypesOverride={workflowTreeNodeTypes} panModeActive={false} nodes={nodes} edges={graph.edges}
          onNodesChange={onNodesChange} onNodeDragStop={(_, node) => saveNodePosition(node)}
          onInit={(instance) => { canvas.current = instance; }}
          onNodeClick={(_, node) => {
            const data = node.data as TreeCardData;
            if (data.kind === "ticket") data.select();
          }}
          fitView fitViewOptions={fitViewOptions} />
      </ReactFlowProvider>
      <div className="workflow-tree-canvas-controls" role="group" aria-label={labels.fit}>
        <button type="button" onClick={() => void canvas.current?.zoomOut()} title={labels.zoomOut} aria-label={labels.zoomOut}>−</button>
        <button type="button" onClick={() => void canvas.current?.fitView(fitViewOptions)}>{labels.fit}</button>
        <button type="button" onClick={() => void canvas.current?.zoomIn()} title={labels.zoomIn} aria-label={labels.zoomIn}>+</button>
      </div>
    </div>
  );
}
