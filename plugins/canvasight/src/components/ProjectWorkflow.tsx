import { nanoid } from "nanoid";
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref, type RefObject } from "react";
import * as RadixDialog from "@radix-ui/react-dialog";
import type { XYPosition } from "@xyflow/react";
import type { ConnectedNodeMenuAnchor } from "../application/CanvasActionsContext";
import {
  canStartTicket,
  isSkillTicket,
  specRelativePath,
  specGate,
  parseFeatureDraft,
  pendingDependencies,
  ticketGroups,
  type FeatureDraft,
  type TicketStatus,
  type WorkflowCardKind,
  type WorkflowChange,
  type WorkflowDecision,
  type WorkflowAsset,
  type WorkflowGroup,
  type WorkflowSnapshot,
  type WorkflowSpec,
  type WorkflowTicket
} from "../domain/projectWorkflow";
import { canvasightApi, WorkflowDeliveryUnknownError } from "../lib/canvasightApi";
import { chooseCanvasFiles, filesToInputs } from "../infrastructure/fileInputs";
import { useI18n } from "../lib/i18n";
import { SpecDetails, TicketDeliveryFiles, TicketReviewEvidence, TicketSpecDetails, skillCheckMessage, ticketSpecMessage } from "./WorkflowSpecDetails";
import { Icon } from "./ui/icon";
import { IconButton } from "./ui/icon-button";
import { WorkflowTreeCanvas, type TreeEdit, type WorkflowTreeControls } from "./WorkflowTreeCanvas";

const labels = {
  zh: {
    panel: "项目工作流", board: "看板", closeBoard: "关闭看板",
    newFeature: "拆分功能", description: "描述这个功能及其预期结果", generate: "请 Codex 拆分",
    generating: "已请求 Codex 生成草稿。草稿保存后会出现在这里。",
    paste: "粘贴草稿 JSON", json: "草稿 JSON", draft: "审核功能草稿", discard: "放弃草稿",
    confirm: "确认生成卡片", invalid: "请补齐功能、Issue 和 Ticket 字段。每个 Issue 至少有一张 Ticket，每张 Ticket 有独立 key、交付说明和验收条件。",
    ticketDescription: "交付说明", acceptance: "验收条件", evidence: "验收证据", submit: "提交验收",
    accept: "通过验收", return: "退回开发", start: "开始", blocked: "受阻", pending: "前置待验收",
    loading: "正在加载工作流…", closePanel: "关闭侧栏",
    createFeature: "新功能", createIssue: "新 Issue", createTicket: "新 Ticket", createNote: "补充说明", saveCriteria: "保存验收与前置",
    criterionMissing: "填写验收条件后可启动",
    prerequisites: "前置 Ticket（可选）",
    emptyColumn: "暂无 Ticket", title: "标题", edit: "编辑", showJson: "编辑 JSON", hideJson: "隐藏 JSON",
    dependency: "前置 Ticket ID 或草稿 key（逗号分隔）", reason: "写下测试命令、结果或交付链接",
    success: "已启动 Ticket。", queued: "Ticket 已加入浏览器运行队列。",
    unknownDelivery: "已预留该 Ticket，Codex 未确认收到。请先查看当前对话，必要时继续处理同一张 Ticket。",
    noBridge: "请在 Codex 聊天中输入功能描述，请它生成 Canvasight 功能草稿。草稿生成后可在这里刷新查看。"
  },
  en: {
    panel: "Project workflow", board: "Board", closeBoard: "Close board",
    newFeature: "Break down a feature", description: "Describe the feature and its expected outcome", generate: "Ask Codex to break down",
    generating: "Requested a draft from Codex. It will appear here after it is saved.",
    paste: "Paste draft JSON", json: "Draft JSON", draft: "Review feature draft", discard: "Discard draft",
    confirm: "Create cards", invalid: "Complete the feature, issue, and ticket fields. Give each issue at least one ticket and each ticket a key, delivery description, and acceptance criteria.",
    ticketDescription: "Deliverable", acceptance: "Acceptance criteria", evidence: "Acceptance evidence", submit: "Submit for review",
    accept: "Accept", return: "Return to development", start: "Start", blocked: "Blocked", pending: "Waiting for acceptance",
    loading: "Loading workflow…", closePanel: "Close side panel",
    createFeature: "New feature", createIssue: "New issue", createTicket: "New ticket", createNote: "Note", saveCriteria: "Save acceptance and prerequisites",
    criterionMissing: "Add acceptance criteria before starting",
    prerequisites: "Prerequisite tickets (optional)",
    emptyColumn: "No tickets", title: "Title", edit: "Edit", showJson: "Edit JSON", hideJson: "Hide JSON",
    dependency: "Prerequisite ticket IDs or draft keys (comma-separated)", reason: "Add a test command, result, or delivery link",
    success: "Ticket started.", queued: "Ticket added to the browser run queue.",
    unknownDelivery: "The ticket is reserved, but delivery is unconfirmed. Check the current Codex chat, then continue the same ticket if needed.",
    noBridge: "Describe the feature in Codex chat and ask it to stage a Canvasight feature draft. Refresh here when it is ready."
  }
};

const statusLabels = {
  zh: { todo: "未开始", in_progress: "开发中", in_review: "待验收", accepted: "已验收" },
  en: { todo: "To do", in_progress: "In progress", in_review: "In review", accepted: "Accepted" }
} satisfies Record<keyof typeof labels, Record<TicketStatus, string>>;

const draftExample = '{\n  "title": "",\n  "description": "",\n  "issues": [{\n    "title": "",\n    "description": "",\n    "tickets": [{"key": "A", "title": "", "description": "", "acceptance": "", "dependsOn": []}]\n  }]\n}';
const draftJson = (feature: FeatureDraft) => JSON.stringify(feature, null, 2);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
const latestSnapshot = (current: WorkflowSnapshot | null, incoming: WorkflowSnapshot) =>
  current?.revision !== undefined && incoming.revision !== undefined && current.revision >= incoming.revision ? current : incoming;

interface DraftEditor {
  requestId: string;
  source: string;
  staged: boolean;
}

type Edit = Extract<WorkflowChange, { action: "edit-card" }>;
type HistoryAction = { type: "add"; kind: WorkflowCardKind; id: string }
  | { type: "move"; id: string; from: XYPosition; to: XYPosition }
  | { type: "move-group"; from: Record<string, XYPosition | null>; to: Record<string, XYPosition> }
  | { type: "edit"; command: Edit }
  | { type: "groups"; from: WorkflowGroup[]; to: WorkflowGroup[] }
  | { type: "assets"; from: WorkflowAsset[]; to: WorkflowAsset[]; oldGroups?: WorkflowGroup[]; newGroups?: WorkflowGroup[] };

export interface ProjectWorkflowState {
  projectPath: string;
  undo: boolean;
  redo: boolean;
  busy: boolean;
  zoom: number;
  selectedId: string | null;
  tickets: WorkflowTicket[];
  specs?: WorkflowSpec[];
  canGroup: boolean;
  canUngroup: boolean;
}

export interface ProjectWorkflowControls {
  fit(): void;
  zoom(value: number): void;
  addChild(anchor: ConnectedNodeMenuAnchor): void;
  addAssets(): void;
  group(): void;
  ungroup(): void;
  undo(): void;
  redo(): void;
  refresh(): void;
  locate(id: string): void;
  select(id: string): void;
  run(id?: string): void;
}

export function ProjectWorkflow({ projectPath, projectName, onClose, onCloseBoard, boardTriggerRef, ref, visible, view, onState, panModeActive }: {
  projectPath: string;
  projectName: string;
  onClose: () => void;
  onCloseBoard: () => void;
  boardTriggerRef: RefObject<HTMLButtonElement | null>;
  ref: Ref<ProjectWorkflowControls>;
  visible: boolean;
  view: "tree" | "board";
  onState: (state: ProjectWorkflowState) => void;
  panModeActive: boolean;
}) {
  const { language } = useI18n();
  const copy = labels[language];
  const status = statusLabels[language];
  const boardOpen = visible && view === "board";
  const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [description, setDescription] = useState("");
  const [unsavedSpec, setUnsavedSpec] = useState<{ id: string; title: string; body: string } | null>(null);
  const [selectedSpecVersion, setSelectedSpecVersion] = useState<number | undefined>();
  const [selectedSpecId, setSelectedSpecId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [evidence, setEvidence] = useState("");
  const [editor, setEditor] = useState<DraftEditor | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [focusCardId, setFocusCardId] = useState<string | null>(null);
  const [canvasSelection, setCanvasSelection] = useState<string | null>(null);
  const [canvasSelectionIds, setCanvasSelectionIds] = useState<string[]>([]);
  const [criteria, setCriteria] = useState("");
  const criteriaBase = useRef({ acceptance: "", dependsOn: [] as string[] });
  const [prerequisites, setPrerequisites] = useState<string[]>([]);
  const [zoom, setZoom] = useState(1);
  const [history, setHistory] = useState<{ undo: HistoryAction[]; redo: HistoryAction[] }>({ undo: [], redo: [] });
  const historyRef = useRef(history);
  const [positionRestore, setPositionRestore] = useState<{ id: string; position: XYPosition } | null>(null);
  const [restoreGroupPositions, setRestoreGroupPositions] = useState<Record<string, XYPosition | null> | null>(null);
  const treeRef = useRef<WorkflowTreeControls>(null);
  const boardDialogRef = useRef<HTMLDivElement>(null);
  const [showJson, setShowJson] = useState(false);
  const pending = useRef(false);
  const inlineSave = useRef<Promise<boolean> | null>(null);
  const loadGeneration = useRef(0);
  const refresh = useCallback(async (silent = false) => {
    const generation = ++loadGeneration.current;
    try {
      const next = await canvasightApi.getWorkflow();
      if (generation !== loadGeneration.current) return;
      setSnapshot(current => latestSnapshot(current, next));
      if (!silent) setError("");
      if (next.draft?.requestId) {
        const stage = next.draft;
        setEditor((current) => current?.requestId === stage.requestId
          ? current
          : { requestId: stage.requestId, source: draftJson(stage.feature), staged: true });
      }
    } catch (error) {
      if (!silent && generation === loadGeneration.current) setError(errorMessage(error));
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => { loadGeneration.current++; };
  }, [refresh]);

  const stagedId = snapshot?.draft?.requestId;
  useEffect(() => {
    if (stagedId) setComposeOpen(true);
  }, [stagedId]);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      if (!document.hidden && !pending.current) await refresh(true);
      if (active) timer = window.setTimeout(poll, 2000);
    };
    timer = window.setTimeout(poll, 2000);
    return () => { active = false; window.clearTimeout(timer); };
  }, [visible, refresh]);

  const parsed = editor ? parseFeatureDraft(editor.source, true) : null;
  const validDraft = editor ? parseFeatureDraft(editor.source) : null;
  const selected = snapshot?.tickets.find((ticket) => ticket.id === selectedId);
  const selectedIssue = snapshot?.issues.find(issue => issue.id === selected?.issueId);
  const selectedSpec = snapshot?.specs?.find(spec => spec.id === selectedSpecId);
  const selectedBaseline = snapshot?.specs?.find(spec => spec.id === selected?.specBinding?.specId);
  const gate = selected && specGate(selected, selectedBaseline);
  const checkPending = selected && isSkillTicket(selected) && (selected.skillCheck?.result !== "passed" || selected.skillCheck.specVersion !== selected.specBinding?.version);
  const selectedBlocked = selected && snapshot ? pendingDependencies(selected, snapshot.tickets) : [];
  const inspectorState = selected && ticketInspectorState(selected, gate, selectedBlocked.length > 0, Boolean(checkPending), language === "zh");
  const manualInProgress = selected?.status === "in_progress" && !isSkillTicket(selected);
  const showActions = selected && (selected.status === "todo" || manualInProgress || selected.status === "in_review");
  const nameFor = (id: string) => snapshot?.tickets.find((ticket) => ticket.id === id)?.title || id;
  const activeTicketId = view === "tree" ? canvasSelection : selectedId;
  const selectedMembers = canvasSelectionIds.filter(id => id !== "workflow-project-root" && !(snapshot?.groups ?? []).some(group => group.id === id));
  const canGroup = Boolean(snapshot && selectedMembers.length >= 2);
  const canUngroup = Boolean(snapshot?.groups?.some(group => canvasSelectionIds.includes(group.id) || group.memberIds.some(id => canvasSelectionIds.includes(id))));
  const canRun = (ticket: WorkflowTicket) => canStartTicket(ticket, snapshot?.tickets ?? [], snapshot?.specs);

  useEffect(() => {
    onState({ projectPath, undo: history.undo.length > 0, redo: history.redo.length > 0, busy, zoom,
      selectedId: activeTicketId, tickets: snapshot?.tickets ?? [], specs: snapshot?.specs, canGroup, canUngroup });
  }, [projectPath, onState, history, busy, zoom, activeTicketId, snapshot, canGroup, canUngroup]);

  const updateSelection = useCallback((id: string | null, ids: string[] = []) => {
    setCanvasSelection(id);
    setCanvasSelectionIds(current => current.length === ids.length && current.every((item, index) => item === ids[index]) ? current : ids);
  }, []);

  function select(ticket: WorkflowTicket) {
    if (pending.current) return;
    setSelectedSpecId(null);
    setSelectedId(ticket.id);
    setComposeOpen(false);
    setEvidence(ticket.evidence || "");
    criteriaBase.current = { acceptance: ticket.acceptance, dependsOn: ticket.dependsOn };
    setCriteria(ticket.acceptance);
    setPrerequisites(ticket.dependsOn);
  }

  function openComposer() {
    if (pending.current) return;
    setSelectedSpecId(null);
    setSelectedId(null);
    setComposeOpen(true);
  }

  function selectSpec(spec: WorkflowSpec, version?: number) {
    if (pending.current) return;
    setSelectedId(null);
    setComposeOpen(false);
    setSelectedSpecVersion(version);
    setSelectedSpecId(spec.id);
  }

  function addCard(kind: WorkflowCardKind | "spec", parentId?: string) {
    if (pending.current) return;
    setSelectedId(null);
    setSelectedSpecId(null);
    setComposeOpen(false);
    void transact(async () => {
      if (kind === "spec" && parentId) {
        const id = "workflow-spec-" + nanoid();
        await change({ action: "sync-spec", specId: id, parentId, title: language === "zh" ? "新规格" : "New spec", body: "" });
        setFocusCardId(id);
        return;
      }
      if (kind === "spec") return;
      const title = { feature: copy.createFeature, issue: copy.createIssue, ticket: copy.createTicket, note: copy.createNote }[kind];
      const next = await change({ action: "add-card", requestId: nanoid(), kind, parentId, title, description: "", inline: true });
      const collection = { feature: next.features, issue: next.issues, ticket: next.tickets, note: next.notes }[kind];
      const id = collection?.at(-1)?.id;
      if (!id) throw new Error("Created card is absent from the saved workflow.");
      remember({ type: "add", kind, id });
      setFocusCardId(id);
    });
  }

  function closeInspector() {
    if (boardOpen) {
      const focusTarget = boardDialogRef.current?.querySelector<HTMLButtonElement>('.workflow-ticket[aria-pressed="true"]')
        ?? boardDialogRef.current?.querySelector<HTMLButtonElement>(".workflow-board-close");
      requestAnimationFrame(() => focusTarget?.focus());
    }
    setSelectedSpecId(null);
    setSelectedId(null);
    setComposeOpen(false);
  }

  const remember = useCallback((action: HistoryAction) => {
    historyRef.current = { undo: [...historyRef.current.undo.slice(-49), action], redo: [] };
    setHistory(historyRef.current);
  }, []);

  async function liveWorkflow(): Promise<WorkflowSnapshot> {
    await inlineSave.current;
    return canvasightApi.getWorkflow();
  }

  function addAssets() {
    if (!snapshot || pending.current || view !== "tree") return;
    const parentId = [...snapshot.features, ...snapshot.issues, ...snapshot.tickets, ...(snapshot.notes ?? [])]
      .find(card => card.id === canvasSelection)?.id;
    chooseCanvasFiles(files => { void transact(async () => {
      const attachments = await canvasightApi.saveAttachments(projectPath, await filesToInputs(files, "upload"));
      if (!attachments.length) return;
      const before = await liveWorkflow();
      const next = await change({ action: "add-assets", requestId: nanoid(), parentId, attachments, expectedRevision: before.revision });
      remember({ type: "assets", from: before.assets ?? [], to: next.assets ?? [] });
      const added = next.assets?.find(asset => asset.attachment.id === attachments[0].id);
      if (added) treeRef.current?.locate(added.id);
    }); });
  }

  function replaceAsset(assetId: string) {
    if (!snapshot || pending.current) return;
    chooseCanvasFiles(files => { void transact(async () => {
      const [attachment] = await canvasightApi.saveAttachments(projectPath, await filesToInputs(files, "upload"));
      if (!attachment) return;
      const before = await liveWorkflow();
      const next = await change({ action: "replace-asset", assetId, attachment, expectedRevision: before.revision });
      remember({ type: "assets", from: before.assets ?? [], to: next.assets ?? [] });
    }); }, false);
  }

  function removeAsset(assetId: string) {
    if (!snapshot) return;
    void transact(async () => {
      const before = await liveWorkflow();
      const next = await change({ action: "remove-asset", assetId, expectedRevision: before.revision });
      remember({ type: "assets", from: before.assets ?? [], to: next.assets ?? [], oldGroups: before.groups ?? [], newGroups: next.groups ?? [] });
    });
  }

  function changeGroups(command: Extract<WorkflowChange, { action: "group-cards" | "ungroup-cards" | "edit-group" }>) {
    if (!snapshot || view !== "tree") return;
    void transact(async () => {
      const before = await liveWorkflow();
      const from = before.groups ?? [];
      const next = await change({ ...command, expectedRevision: before.revision });
      const to = next.groups ?? [];
      if (JSON.stringify(from) !== JSON.stringify(to)) remember({ type: "groups", from, to });
    });
  }

  function replay(direction: "undo" | "redo") {
    void transact(async () => {
      if (inlineSave.current && !await inlineSave.current) return;
      const entry = historyRef.current[direction].at(-1);
      if (!entry) return;
      if (entry.type === "add") {
        await change({ action: direction === "undo" ? "undo-add-card" : "redo-add-card", kind: entry.kind, cardId: entry.id });
        if (direction === "undo" && selectedId === entry.id) setSelectedId(null);
      } else if (entry.type === "move") {
        setPositionRestore({ id: entry.id, position: direction === "undo" ? entry.from : entry.to });
      } else if (entry.type === "move-group") {
        setRestoreGroupPositions({ ...(direction === "undo" ? entry.from : entry.to) });
      } else if (entry.type === "groups") {
        await change({ action: "set-groups", base: direction === "undo" ? entry.to : entry.from,
          groups: direction === "undo" ? entry.from : entry.to });
      } else if (entry.type === "assets") {
        await change({ action: "set-assets", base: direction === "undo" ? entry.to : entry.from, assets: direction === "undo" ? entry.from : entry.to,
          ...(entry.oldGroups && entry.newGroups ? { baseGroups: direction === "undo" ? entry.newGroups : entry.oldGroups,
            groups: direction === "undo" ? entry.oldGroups : entry.newGroups } : {}) });
      } else {
        const { command } = entry;
        await change(direction === "undo" ? { ...command, base: command.changes, changes: command.base } : command);
      }
      const opposite = direction === "undo" ? "redo" : "undo";
      const current = historyRef.current;
      historyRef.current = { ...current, [direction]: current[direction].filter(item => item !== entry), [opposite]: [...current[opposite], entry] };
      setHistory(historyRef.current);
    });
  }

  async function transact(action: () => Promise<void>) {
    if (pending.current) return;
    pending.current = true;
    ++loadGeneration.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (error) {
      setError(error instanceof WorkflowDeliveryUnknownError ? copy.unknownDelivery : errorMessage(error));
      await refresh(true);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  function updateDraft(source: string) {
    setEditor((current) => current ? { ...current, source } : current);
  }

  async function change(change: WorkflowChange) {
    const next = await canvasightApi.changeWorkflow(projectPath, change);
    setSnapshot(current => latestSnapshot(current, next));
    ++loadGeneration.current;
    return next;
  }

  function editCard(command: TreeEdit): Promise<void> {
    const save = (inlineSave.current ?? Promise.resolve()).then(async () => {
      try {
        setError("");
        if (command.kind === "spec") {
          const spec = command.spec;
          await change({ action: "sync-spec", specId: spec.id, parentId: spec.parentId,
            title: command.changes.title ?? command.base.title ?? spec.title, body: command.changes.description ?? command.base.description ?? "",
            path: spec.draft?.path ?? spec.path, baseVersion: spec.version, baseDraftHash: spec.draft?.hash });
          setUnsavedSpec(previous => previous?.id === spec.id ? null : previous);
          return true;
        }
        const next = await change(command);
        const saved = command.kind === "project" ? next.project
          : [...next.features, ...next.issues, ...next.tickets, ...(next.notes ?? [])].find(card => card.id === command.cardId);
        const base: Edit["base"] = {};
        const changes: Edit["changes"] = {};
        if (command.changes.title !== undefined) { base.title = command.base.title; changes.title = saved?.title ?? command.changes.title; }
        if (command.changes.description !== undefined) { base.description = command.base.description; changes.description = saved?.description ?? command.changes.description; }
        remember({ type: "edit", command: { ...command, base, changes } });
        return true;
      } catch (error) {
        if (command.kind === "spec") {
          setUnsavedSpec({ id: command.spec.id, title: command.changes.title ?? command.base.title ?? command.spec.title,
            body: command.changes.description ?? command.base.description ?? "" });
          setSelectedSpecId(command.spec.id);
          setSelectedId(null);
          setComposeOpen(false);
        }
        setError(errorMessage(error));
        await refresh(true);
        return false;
      }
    });
    inlineSave.current = save;
    return save.then(() => { if (inlineSave.current === save) inlineSave.current = null; });
  }

  function generate() {
    const request = description.trim();
    if (!request) return;
    if (!canvasightApi.canSendFollowUpMessage()) {
      setNotice(copy.noBridge);
      return;
    }
    const prompt = [
      "Stage an editable Canvasight feature draft using stage_canvasight_feature_draft.",
      `Project path: ${projectPath}`,
      "Break the feature into independently verifiable Issues, then actionable Tickets with unique keys, descriptions and observable acceptance criteria.",
      "Use dependsOn only for actual prerequisites. Use draft ticket keys or existing project Ticket IDs.",
      "Stage the draft for review. Do not confirm the draft, create live cards, or start work.",
      `Feature description: ${request}`
    ].join("\n\n");
    void transact(async () => {
      await canvasightApi.sendFollowUpMessage({ prompt, content: [{ type: "text", text: prompt }] });
      setNotice(copy.generating);
      await refresh(true);
    });
  }

  function commit() {
    if (!editor || !validDraft) return;
    void transact(async () => {
      await change({ action: "commit", requestId: editor.requestId, feature: validDraft });
      setEditor(null);
      setDescription("");
      setComposeOpen(false);
    });
  }

  function discard() {
    if (!editor) return;
    void transact(async () => {
      if (editor.staged) await change({ action: "discard", requestId: editor.requestId });
      setEditor(null);
      setComposeOpen(false);
    });
  }

  function start(ticket: WorkflowTicket) {
    void transact(async () => {
      const save = inlineSave.current;
      if (save && !await save) return;
      const result = await canvasightApi.startWorkflowTicket(projectPath, ticket.id, ticket.specBinding?.version);
      if (result.workflow) {
        const next = result.workflow;
        setSnapshot(current => latestSnapshot(current, next));
      }
      else await refresh(true);
      setNotice(result.status === "queued" ? copy.queued : copy.success);
    });
  }

  function saveCriteria(ticket: WorkflowTicket) {
    void transact(async () => {
      await change({ action: "edit-card", kind: "ticket", cardId: ticket.id,
        base: criteriaBase.current,
        changes: { acceptance: criteria.trim(), dependsOn: prerequisites } });
      criteriaBase.current = { acceptance: criteria.trim(), dependsOn: prerequisites };
    });
  }

  useImperativeHandle(ref, () => ({
    fit: () => treeRef.current?.fit(),
    zoom: value => treeRef.current?.zoom(value),
    addChild: anchor => treeRef.current?.addChild(anchor),
    addAssets,
    group() {
      if (canGroup) changeGroups({ action: "group-cards", requestId: nanoid(), memberIds: selectedMembers, title: language === "zh" ? "新建分组" : "New group" });
    },
    ungroup() { if (canUngroup) changeGroups({ action: "ungroup-cards", ids: canvasSelectionIds }); },
    undo: () => replay("undo"),
    redo: () => replay("redo"),
    refresh: () => { void transact(async () => { await inlineSave.current; await refresh(); }); },
    locate: id => treeRef.current?.locate(id),
    select(id) { const ticket = snapshot?.tickets.find(item => item.id === id); if (ticket) select(ticket); },
    run(id = activeTicketId ?? "") { const ticket = snapshot?.tickets.find(item => item.id === id); if (ticket && canRun(ticket)) start(ticket); }
  }));

  function decide(ticket: WorkflowTicket, action: WorkflowDecision) {
    void transact(async () => {
      if (action === "submit") {
        await change({ action, ticketId: ticket.id, evidence: evidence.trim(), specVersion: ticket.specBinding?.version });
      } else {
        await change({ action, ticketId: ticket.id, reviewVersion: ticket.reviewVersion ?? 0, specVersion: ticket.specBinding?.version });
        if (action === "return") setEvidence(ticket.evidence || "");
      }
    });
  }

  function specAction(command: WorkflowChange) {
    void transact(async () => { if (inlineSave.current && !await inlineSave.current) return; await change(command); });
  }

  function openArtifact(path: string) {
    void canvasightApi.openWorkflowArtifact(projectPath, path).catch(error => setError(errorMessage(error)));
  }

  function openSpecReference(sourcePath: string | undefined, href: string) {
    const path = specRelativePath(sourcePath, href);
    if (!path) { setError(language === "zh" ? "该引用没有可定位的项目路径。" : "This reference has no project-relative path."); return; }
    const linked = snapshot?.tickets.find(ticket => (ticket.skillSource?.path ?? ticket.specBinding?.path) === path);
    if (linked) {
      select(linked);
      if (view === "tree") treeRef.current?.locate(linked.id);
    } else openArtifact(path);
  }

  function card(ticket: WorkflowTicket, issueTitle: string | undefined) {
    const spec = snapshot?.specs?.find(item => item.id === ticket.specBinding?.specId);
    const specMessage = ticketSpecMessage(ticket, spec, language === "zh");
    const checkMessage = skillCheckMessage(ticket, language === "zh");
    const checked = ticket.skillCheck?.specVersion === ticket.specBinding?.version ? ticket.skillCheck : undefined;
    const checkTone = checked?.result === "passed" && ticket.status === "in_progress" ? undefined : checked?.result;
    const blockers = ticket.status === "todo" ? pendingDependencies(ticket, snapshot?.tickets ?? []) : [];
    const missingCriteria = ticket.status === "todo" && !ticket.acceptance.trim();
    const blocked = ticket.status === "todo" && !canRun(ticket);
    return (
      <button key={ticket.id} type="button" className="workflow-ticket" aria-pressed={selectedId === ticket.id} onClick={event => {
        const trigger = event.currentTarget;
        select(ticket);
        requestAnimationFrame(() => {
          if (trigger.isConnected && getComputedStyle(trigger).visibility === "hidden") {
            boardDialogRef.current?.querySelector<HTMLButtonElement>(".ticket-inspector-close")?.focus();
          }
        });
      }}>
        <span className="workflow-ticket-heading">
          <span className="workflow-ticket-title">{ticket.title}</span>
          <small className={"workflow-state workflow-state-" + (blocked ? "blocked" : ticket.status)}>
            {blocked ? copy.blocked : status[ticket.status]}
          </small>
        </span>
        {issueTitle && <small className="workflow-ticket-issue">{issueTitle}</small>}
        {(specMessage || checkMessage || blockers.length > 0 || missingCriteria) && <span className="workflow-ticket-card-meta">
          {specMessage && <small className={"workflow-ticket-spec" + (specGate(ticket, spec) ? " workflow-blocked" : "")}>{specMessage}</small>}
          {checkMessage && <small className="workflow-ticket-check" data-result={checkTone}>{checkMessage}</small>}
          {blockers.length > 0 && <small className="workflow-ticket-blocker">{copy.pending} · {blockers.map(nameFor).join(" · ")}</small>}
          {missingCriteria && <small className="workflow-ticket-blocker">{copy.criterionMissing}</small>}
        </span>}
      </button>
    );
  }

  function ticketContext(ticket: WorkflowTicket, part: "binding" | "history") {
    return <TicketSpecDetails part={part} ticket={ticket} specs={snapshot?.specs ?? []}
      busy={busy} onOpen={openArtifact} onAction={specAction} onOpenSpec={(spec, version) => {
        selectSpec(spec, version);
        if (view === "tree") treeRef.current?.locate(spec.id);
      }} />;
  }

  const inspector = (
      <>
        {selectedSpec && <SpecDetails spec={selectedSpec} initialVersion={selectedSpecVersion} onReference={openSpecReference} unsaved={unsavedSpec?.id === selectedSpec.id ? unsavedSpec : null} tickets={snapshot!.tickets} busy={busy} onAction={specAction} onOpen={openArtifact} onSelectTicket={ticket => { select(ticket); if (view === "tree") treeRef.current?.locate(ticket.id); }} onClose={closeInspector} />}
        {composeOpen && !selected && !selectedSpec && <aside className="workflow-detail workflow-editor" aria-label={copy.newFeature}>
          <header><h2>{copy.newFeature}</h2><button type="button" aria-label={copy.closePanel} onClick={closeInspector} disabled={busy}>×</button></header>
          <form className="workflow-composer" onSubmit={(event) => { event.preventDefault(); generate(); }}>
            <label>{copy.newFeature}<textarea rows={2} placeholder={copy.description} value={description} onChange={(event) => setDescription(event.currentTarget.value)} /></label>
            <div className="workflow-actions">
              <button type="submit" disabled={!description.trim() || busy || !!editor}>{copy.generate}</button>
              <button type="button" disabled={busy} onClick={() => {
                setShowJson(true);
                setEditor((current) => current ?? { requestId: nanoid(), source: "", staged: false });
              }}>{copy.paste}</button>
            </div>
          </form>
          {editor && (
            <section className="workflow-draft" aria-label={copy.draft}>
              <header>
                <h2>{copy.draft}</h2>
                {parsed && <button type="button" onClick={() => setShowJson(!showJson)}>{showJson ? copy.hideJson : copy.showJson}</button>}
              </header>
              {(showJson || !parsed) && <label>{copy.json}<textarea
                className="workflow-json" rows={10} value={editor.source} placeholder={draftExample}
                onChange={(event) => updateDraft(event.currentTarget.value)}
              /></label>}
              {parsed && <DraftFields draft={parsed} copy={copy} onChange={(feature) => updateDraft(draftJson(feature))} />}
              {!validDraft && <p className="workflow-notice">{copy.invalid}</p>}
              <div className="workflow-actions">
                <button type="button" onClick={discard} disabled={busy}>{copy.discard}</button>
                <button type="button" onClick={commit} disabled={busy || !validDraft} className="workflow-primary">{copy.confirm}</button>
              </div>
            </section>
          )}
        </aside>}
        {selected && inspectorState && (
          <aside key={selected.id} className="workflow-detail ticket-inspector" aria-label={selected.title}>
            <header className="ticket-inspector-header">
              <div className="ticket-inspector-heading">
                {selectedIssue && <p className="ticket-inspector-context"><Icon name="stack" size={14} />{selectedIssue.title}</p>}
                <h2>{selected.title}</h2>
                <div className="ticket-inspector-meta">
                  <span className="ticket-inspector-status" data-tone={inspectorState.tone}>
                    <Icon name={inspectorState.icon} size={14} />{inspectorState.label}
                  </span>
                  {!!selected.reviewVersion && <span className="ticket-inspector-round">
                    {language === "zh" ? `第 ${selected.reviewVersion} 轮验收` : `Review round ${selected.reviewVersion}`}
                  </span>}
                </div>
              </div>
              <IconButton className="ticket-inspector-close" icon="x" filled={false} size="md"
                aria-label={language === "zh" ? "关闭 Ticket 详情" : "Close ticket detail"} onClick={closeInspector} />
            </header>
            <div className="ticket-inspector-body">
              {gate && ticketContext(selected, "binding")}
              {selectedBlocked.length > 0 && <section className="ticket-review-evidence">
                <div className="ticket-review-result" data-tone="warning">
                  <div className="ticket-review-result__heading">
                    <Icon name="warning-wrap" size={18} />
                    <h3>{copy.pending}</h3>
                  </div>
                  <ul className="ticket-review-facts ticket-inspector-blockers">
                    {selectedBlocked.map(id => <li key={id}>{nameFor(id)}</li>)}
                  </ul>
                </div>
              </section>}
              <TicketReviewEvidence ticket={selected} spec={selectedBaseline} onOpen={openArtifact} />
              {selected.status === "todo" ? <form className="ticket-inspector-section"
                onSubmit={event => { event.preventDefault(); saveCriteria(selected); }}>
                <h3><label className="ticket-inspector-field-label" htmlFor="workflow-inspector-criteria">{copy.acceptance}</label></h3>
                <textarea className="ticket-inspector-field" id="workflow-inspector-criteria" rows={3} placeholder={copy.criterionMissing} value={criteria}
                  onChange={event => setCriteria(event.currentTarget.value)} />
                {(snapshot?.tickets.length ?? 0) > 1 && <details className="ticket-inspector-disclosure ticket-inspector-prerequisites">
                  <summary>{copy.prerequisites} <span>{prerequisites.length}</span></summary>
                  <fieldset className="workflow-prerequisites" aria-label={copy.prerequisites}>
                    {snapshot!.tickets.filter(ticket => ticket.id !== selected.id).map(ticket => <label key={ticket.id}>
                      <input type="checkbox" checked={prerequisites.includes(ticket.id)} onChange={event => {
                        const checked = event.currentTarget.checked;
                        setPrerequisites(current => checked ? [...current, ticket.id] : current.filter(id => id !== ticket.id));
                      }} />
                      <span>{ticket.title}</span><small>{status[ticket.status]}</small>
                    </label>)}
                  </fieldset>
                </details>}
                <div className="workflow-actions ticket-inspector-form-actions">
                  <button type="submit" disabled={busy || (criteria.trim() === selected.acceptance && prerequisites.join() === selected.dependsOn.join())}>{copy.saveCriteria}</button>
                </div>
              </form> : <section className="ticket-inspector-section">
                <h3>{copy.acceptance}</h3>
                <AcceptanceCriteria value={selected.acceptance} empty={language === "zh" ? "尚未填写验收条件" : "No acceptance criteria recorded"} />
              </section>}
              {manualInProgress && <section className="ticket-inspector-section">
                <h3><label className="ticket-inspector-field-label" htmlFor="workflow-inspector-evidence">{copy.evidence}</label></h3>
                <textarea className="ticket-inspector-field" id="workflow-inspector-evidence" rows={4} placeholder={copy.reason} value={evidence}
                  onChange={event => setEvidence(event.currentTarget.value)} />
              </section>}
              <TicketDeliveryFiles ticket={selected} onOpen={openArtifact} />
              {!gate && ticketContext(selected, "binding")}
              {selected.description.trim() && <details className="ticket-inspector-disclosure ticket-inspector-description">
                <summary>{copy.ticketDescription}</summary><p>{selected.description}</p>
              </details>}
              {ticketContext(selected, "history")}
            </div>
            {showActions && <footer className="ticket-inspector-footer workflow-actions">
              {selected.status === "todo" && <button type="button" className="workflow-primary" onClick={() => start(selected)} disabled={busy || !canRun(selected)}><Icon name="play-sm" size={16} />{copy.start}</button>}
              {manualInProgress && <button type="button" className="workflow-primary" onClick={() => decide(selected, "submit")} disabled={busy || !evidence.trim() || Boolean(gate || checkPending)}>{copy.submit}</button>}
              {selected.status === "in_review" && <>
                <button type="button" onClick={() => decide(selected, "return")} disabled={busy}><Icon name="arrow-curved-left" size={15} />{copy.return}</button>
                <button type="button" className="workflow-primary" onClick={() => decide(selected, "accept")} disabled={busy || Boolean(gate || checkPending)}><Icon name="check-md" size={16} />{copy.accept}</button>
              </>}
            </footer>}
          </aside>
        )}
      </>
  );

  const feedback = (
    <div className="workflow-feedback">
      {error && <p role="alert" className="workflow-error">{error}</p>}
      {notice && <p role="status" className="workflow-notice">{notice}</p>}
      {!snapshot && !error && <p role="status">{copy.loading}</p>}
    </div>
  );

  return (
    <>
      <section className="project-workflow" aria-label={copy.panel} hidden={!visible} inert={!visible || boardOpen} onKeyDown={(event) => {
        if (event.key === "Escape" && !boardOpen && !busy && !event.defaultPrevented && !event.nativeEvent.isComposing) {
          event.stopPropagation();
          if (selected || selectedSpec || composeOpen) closeInspector();
          else onClose();
        }
      }}>
        <div className="workflow-body">
          <div className="workflow-main">
            {snapshot && <div className={`workflow-stage ${boardOpen ? "is-hidden" : ""}`}>
              <WorkflowTreeCanvas ref={treeRef} projectPath={projectPath} projectName={projectName} snapshot={snapshot} onAdd={addCard} onEdit={editCard}
                focusCardId={focusCardId} onFocusHandled={id => setFocusCardId(current => current === id ? null : current)}
                onSelectionChange={updateSelection} onZoomChange={setZoom} panModeActive={panModeActive} positionRestore={positionRestore}
                onEditGroup={(groupId, fields) => changeGroups({ action: "edit-group", groupId, ...fields })}
                onUngroup={ids => changeGroups({ action: "ungroup-cards", ids })}
                onReplaceAsset={replaceAsset} onRemoveAsset={removeAsset}
                onMoveCard={(id, from, to) => remember({ type: "move", id, from, to })}
                onMoveGroup={(from, to) => remember({ type: "move-group", from, to })}
                restoreGroupPositions={restoreGroupPositions}
                onStart={start} busy={busy} onSelect={select} onSelectSpec={selectSpec} onSpecReference={openSpecReference} selectedTicketId={selectedId} onDraft={openComposer} />
            </div>}
            {!boardOpen && feedback}
          </div>
          {!boardOpen && inspector}
        </div>
      </section>

      <RadixDialog.Root open={boardOpen} onOpenChange={(open) => { if (!open && !pending.current) onCloseBoard(); }}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="workflow-board-overlay" />
          <RadixDialog.Content ref={boardDialogRef} className="project-workflow workflow-board-dialog" aria-modal="true" aria-describedby={undefined}
            onEscapeKeyDown={event => { if (pending.current || event.isComposing) event.preventDefault(); }}
            onInteractOutside={event => event.preventDefault()}
            onCloseAutoFocus={event => {
              event.preventDefault();
              boardTriggerRef.current?.focus({ preventScroll: true });
            }}>
            <header className="workflow-board-header">
              <RadixDialog.Title className="workflow-board-title">{copy.board}</RadixDialog.Title>
              <RadixDialog.Close asChild>
                <IconButton className="workflow-board-close" filled={false} icon="x" size="md" aria-label={copy.closeBoard} disabled={busy} />
              </RadixDialog.Close>
            </header>
            <div className="workflow-body workflow-board-body">
              <div className="workflow-main">
                {snapshot && <div className="workflow-board">
                  {ticketGroups(snapshot.tickets).map((column) => (
                    <section key={column.status} className="workflow-column" data-status={column.status} aria-label={status[column.status]}>
                      <h3 className="workflow-column-header">{status[column.status]} <span>{column.tickets.length}</span></h3>
                      <div className="workflow-column-cards">
                        {column.tickets.map(ticket => card(ticket, snapshot.issues.find(issue => issue.id === ticket.issueId)?.title))}
                        {!column.tickets.length && <p>{copy.emptyColumn}</p>}
                      </div>
                    </section>
                  ))}
                </div>}
                {feedback}
              </div>
              {inspector}
            </div>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    </>
  );
}

function ticketInspectorState(ticket: WorkflowTicket, gate: ReturnType<typeof specGate>, hasBlockers: boolean, needsCheck: boolean, zh: boolean) {
  if (gate === "pending") return { label: zh ? "待规格批准" : "Spec approval needed", icon: "clock", tone: "warning" };
  if (gate === "stale") return { label: zh ? "待确认新版规格" : "Spec update to review", icon: "clock", tone: "warning" };
  if (ticket.status === "in_review" && needsCheck) return { label: zh ? "待补检查" : "Checks needed", icon: "clock", tone: "warning" };
  if (ticket.status === "in_review") return { label: zh ? "待你验收" : "Your review needed", icon: "clock", tone: "review" };
  if (ticket.status === "accepted") return { label: zh ? "已验收" : "Accepted", icon: "check-circle", tone: "complete" };
  if (ticket.status === "in_progress") {
    if (ticket.skillCheck?.result === "failed" && ticket.skillCheck.specVersion === ticket.specBinding?.version) return { label: zh ? "待修正" : "Fixes needed", icon: "warning-wrap", tone: "warning" };
    if (ticket.decisions?.at(-1)?.action === "return") return { label: zh ? "已退回开发" : "Returned to development", icon: "arrow-curved-left", tone: "warning" };
    if (isSkillTicket(ticket)) return { label: zh ? "开发中 · 待检查" : "Awaiting checks", icon: "tasks", tone: "active" };
    return { label: zh ? "开发中" : "In progress", icon: "tasks", tone: "active" };
  }
  if (hasBlockers) return { label: zh ? "等待前置验收" : "Waiting for prerequisites", icon: "clock", tone: "warning" };
  if (!ticket.acceptance.trim()) return { label: zh ? "待补验收条件" : "Criteria needed", icon: "tasks", tone: "warning" };
  return { label: zh ? "可开始" : "Ready to start", icon: "play-sm", tone: "neutral" };
}

function AcceptanceCriteria({ value, empty }: { value: string; empty: string }) {
  // Newlines and Chinese semicolons commonly separate criteria in the local Markdown tracker.
  const lines = value.trim().split(/(?:\r?\n|；)+/).map(line => line.trim()).filter(Boolean);
  if (lines.length < 2) return <p>{lines[0] || empty}</p>;
  return <ol className="ticket-inspector-criteria-list">{lines.map((line, index) => (
    <li key={index}>{line.replace(/^[-*]\s+(?:\[[ xX]\]\s+)?/, "")}</li>
  ))}</ol>;
}

function DraftFields({ draft, copy, onChange }: { draft: FeatureDraft; copy: typeof labels.zh; onChange: (draft: FeatureDraft) => void }) {
  function edit(update: (draft: FeatureDraft) => void) {
    const next = structuredClone(draft);
    update(next);
    onChange(next);
  }
  const field = (label: string, value: string, update: (value: string) => void) => (
    <label>{label}<input value={value} onChange={(event) => update(event.currentTarget.value)} /></label>
  );
  return (
    <div className="workflow-draft-fields">
      {field("Feature · " + copy.title, draft.title, (value) => edit((current) => { current.title = value; }))}
      {field(copy.ticketDescription, draft.description, (value) => edit((current) => { current.description = value; }))}
      {draft.issues.map((issue, issueIndex) => (
        <details key={issueIndex} open>
          <summary>{issue.title}</summary>
          {field("Issue · " + copy.title, issue.title, (value) => edit((current) => { current.issues[issueIndex].title = value; }))}
          {field(copy.ticketDescription, issue.description, (value) => edit((current) => { current.issues[issueIndex].description = value; }))}
          {issue.tickets.map((ticket, ticketIndex) => {
            const update = (property: "title" | "description" | "acceptance", value: string) => edit((current) => {
              current.issues[issueIndex].tickets[ticketIndex][property] = value;
            });
            return <fieldset key={ticketIndex}>
              <legend>Ticket · {ticket.key}</legend>
              {field(copy.title, ticket.title, (value) => update("title", value))}
              {field(copy.ticketDescription, ticket.description, (value) => update("description", value))}
              {field(copy.acceptance, ticket.acceptance, (value) => update("acceptance", value))}
              <DependencyField
                label={copy.dependency}
                dependencies={ticket.dependsOn ?? []}
                onCommit={(ids) => edit((current) => { current.issues[issueIndex].tickets[ticketIndex].dependsOn = ids; })}
              />
            </fieldset>;
          })}
        </details>
      ))}
    </div>
  );
}

function DependencyField({ label, dependencies, onCommit }: {
  label: string;
  dependencies: string[];
  onCommit: (ids: string[]) => void;
}) {
  return <label>{label}<input
    key={dependencies.join(",")}
    defaultValue={dependencies.join(", ")}
    onBlur={(event) => onCommit(event.currentTarget.value.split(",").map((id) => id.trim()).filter(Boolean))}
  /></label>;
}
