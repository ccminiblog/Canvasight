import { nanoid } from "nanoid";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  parseFeatureDraft,
  pendingDependencies,
  ticketGroups,
  type FeatureDraft,
  type TicketStatus,
  type WorkflowCardKind,
  type WorkflowChange,
  type WorkflowDecision,
  type WorkflowSnapshot,
  type WorkflowTicket
} from "../domain/projectWorkflow";
import { canvasightApi, WorkflowDeliveryUnknownError } from "../lib/canvasightApi";
import { useI18n } from "../lib/i18n";
import { WorkflowTreeCanvas } from "./WorkflowTreeCanvas";

const labels = {
  zh: {
    panel: "项目工作流", tree: "树模式", board: "看板", close: "自由画布", refresh: "刷新",
    newFeature: "拆分功能", description: "描述这个功能及其预期结果", generate: "请 Codex 拆分",
    generating: "已请求 Codex 生成草稿。草稿保存后会出现在这里。",
    paste: "粘贴草稿 JSON", json: "草稿 JSON", draft: "审核功能草稿", discard: "放弃草稿",
    confirm: "确认生成卡片", invalid: "请补齐功能、Issue 和 Ticket 字段。每个 Issue 至少有一张 Ticket，每张 Ticket 有独立 key、交付说明和验收条件。",
    ticketDescription: "交付说明", acceptance: "验收条件", evidence: "验收证据", submit: "提交验收",
    accept: "通过验收", return: "退回开发", start: "开始", blocked: "受阻", pending: "前置待验收",
    loading: "正在加载工作流…", closePanel: "关闭侧栏", cancel: "取消", create: "创建卡片",
    createFeature: "新增功能", createIssue: "新增 Issue", createTicket: "新增 Ticket", createNote: "新增补充说明", parent: "归属",
    prerequisites: "前置 Ticket（可选）",
    emptyColumn: "暂无 Ticket", title: "标题", edit: "编辑", showJson: "编辑 JSON", hideJson: "隐藏 JSON",
    dependency: "前置 Ticket ID 或草稿 key（逗号分隔）", reason: "写下测试命令、结果或交付链接",
    success: "已启动 Ticket。", queued: "Ticket 已加入浏览器运行队列。",
    unknownDelivery: "已预留该 Ticket，Codex 未确认收到。请先查看当前对话，必要时继续处理同一张 Ticket。",
    noBridge: "请在 Codex 聊天中输入功能描述，请它生成 Canvasight 功能草稿。草稿生成后可在这里刷新查看。"
  },
  en: {
    panel: "Project workflow", tree: "Tree", board: "Board", close: "Free canvas", refresh: "Refresh",
    newFeature: "Break down a feature", description: "Describe the feature and its expected outcome", generate: "Ask Codex to break down",
    generating: "Requested a draft from Codex. It will appear here after it is saved.",
    paste: "Paste draft JSON", json: "Draft JSON", draft: "Review feature draft", discard: "Discard draft",
    confirm: "Create cards", invalid: "Complete the feature, issue, and ticket fields. Give each issue at least one ticket and each ticket a key, delivery description, and acceptance criteria.",
    ticketDescription: "Deliverable", acceptance: "Acceptance criteria", evidence: "Acceptance evidence", submit: "Submit for review",
    accept: "Accept", return: "Return to development", start: "Start", blocked: "Blocked", pending: "Waiting for acceptance",
    loading: "Loading workflow…", closePanel: "Close side panel", cancel: "Cancel", create: "Create card",
    createFeature: "Add feature", createIssue: "Add issue", createTicket: "Add ticket", createNote: "Add note", parent: "Parent",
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
  (current?.revision ?? -1) > (incoming.revision ?? -1) ? current : incoming;

interface DraftEditor {
  requestId: string;
  source: string;
  staged: boolean;
}

interface NewCard {
  kind: WorkflowCardKind;
  parentId?: string;
  requestId: string;
  title: string;
  description: string;
  acceptance: string;
  dependsOn: string[];
}

export function ProjectWorkflow({ projectPath, projectName, onClose }: {
  projectPath: string;
  projectName: string;
  onClose: () => void;
}) {
  const { language } = useI18n();
  const copy = labels[language];
  const status = statusLabels[language];
  const [view, setView] = useState<"tree" | "board">("tree");
  const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [description, setDescription] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [evidence, setEvidence] = useState("");
  const [editor, setEditor] = useState<DraftEditor | null>(null);
  const [composeOpen, setComposeOpen] = useState(false);
  const [newCard, setNewCard] = useState<NewCard | null>(null);
  const [showJson, setShowJson] = useState(false);
  const [waitingForDraft, setWaitingForDraft] = useState(0);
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
    if (!waitingForDraft || (stagedId && editor?.requestId === stagedId)) return;
    const poll = window.setInterval(() => { if (!pending.current) void refresh(true); }, 1800);
    const stop = window.setTimeout(() => setWaitingForDraft(0), 120000);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(stop);
    };
  }, [editor?.requestId, refresh, stagedId, waitingForDraft]);

  const parsed = editor ? parseFeatureDraft(editor.source, true) : null;
  const validDraft = editor ? parseFeatureDraft(editor.source) : null;
  const selected = snapshot?.tickets.find((ticket) => ticket.id === selectedId);
  const selectedBlocked = selected && snapshot ? pendingDependencies(selected, snapshot.tickets) : [];
  const nameFor = (id: string) => snapshot?.tickets.find((ticket) => ticket.id === id)?.title || id;
  const displayName = snapshot?.project?.title ?? projectName;
  const parentTitle = !newCard?.parentId || newCard.parentId === "workflow-project-root" ? displayName
    : [...(snapshot?.features ?? []), ...(snapshot?.issues ?? []), ...(snapshot?.tickets ?? [])].find(card => card.id === newCard.parentId)?.title;

  function select(ticket: WorkflowTicket) {
    if (pending.current) return;
    setSelectedId(ticket.id);
    setNewCard(null);
    setComposeOpen(false);
    setEvidence(ticket.evidence || "");
  }

  function openComposer() {
    if (pending.current) return;
    setSelectedId(null);
    setNewCard(null);
    setComposeOpen(true);
  }

  function addCard(kind: WorkflowCardKind, parentId?: string) {
    if (pending.current) return;
    setSelectedId(null);
    setComposeOpen(false);
    setError("");
    setNotice("");
    setNewCard({ kind, parentId, requestId: nanoid(), title: "", description: "", acceptance: "", dependsOn: [] });
  }

  function closeInspector() {
    setNewCard(null);
    setSelectedId(null);
    setComposeOpen(false);
  }

  function createCard() {
    if (!newCard || !newCard.title.trim() || !newCard.description.trim() || (newCard.kind === "ticket" && !newCard.acceptance.trim())) return;
    void transact(async () => {
      const { acceptance, dependsOn, ...card } = newCard;
      await change({ action: "add-card", ...card, ...(card.kind === "ticket" ? { acceptance, dependsOn } : {}) });
      setNewCard(null);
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
  }

  function editCard(command: Extract<WorkflowChange, { action: "edit-card" }>): Promise<void> {
    const save = (inlineSave.current ?? Promise.resolve()).then(async () => {
      try {
        setError("");
        await change(command);
        return true;
      } catch (error) {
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
      setWaitingForDraft(Date.now());
      setNotice(copy.generating);
      await refresh(true);
    });
  }

  function commit() {
    if (!editor || !validDraft) return;
    void transact(async () => {
      await change({ action: "commit", requestId: editor.requestId, feature: validDraft });
      setEditor(null);
      setWaitingForDraft(0);
      setDescription("");
      setComposeOpen(false);
    });
  }

  function discard() {
    if (!editor) return;
    void transact(async () => {
      if (editor.staged) await change({ action: "discard", requestId: editor.requestId });
      setEditor(null);
      setWaitingForDraft(0);
      setComposeOpen(false);
    });
  }

  function start(ticket: WorkflowTicket) {
    void transact(async () => {
      const save = inlineSave.current;
      if (save && !await save) return;
      const result = await canvasightApi.startWorkflowTicket(projectPath, ticket.id);
      if (result.workflow) {
        const next = result.workflow;
        setSnapshot(current => latestSnapshot(current, next));
      }
      else await refresh(true);
      setNotice(result.status === "queued" ? copy.queued : copy.success);
    });
  }

  function decide(ticket: WorkflowTicket, action: WorkflowDecision) {
    void transact(async () => {
      if (action === "submit") {
        await change({ action, ticketId: ticket.id, evidence: evidence.trim() });
      } else {
        await change({ action, ticketId: ticket.id, reviewVersion: ticket.reviewVersion ?? 0 });
        if (action === "return") setEvidence(ticket.evidence || "");
      }
    });
  }

  function card(ticket: WorkflowTicket) {
    const blocked = ticket.status === "todo" && pendingDependencies(ticket, snapshot?.tickets ?? []).length > 0;
    return (
      <button type="button" className="workflow-ticket" onClick={() => select(ticket)} aria-pressed={selectedId === ticket.id}>
        <span>{ticket.title}</span>
        <small className={"workflow-state workflow-state-" + (blocked ? "blocked" : ticket.status)}>
          {blocked ? copy.blocked : status[ticket.status]}
        </small>
      </button>
    );
  }

  return (
    <section className="project-workflow" aria-label={copy.panel} onKeyDown={(event) => {
      event.stopPropagation();
      if (event.key === "Escape" && !busy && !event.defaultPrevented && !event.nativeEvent.isComposing) {
        if (newCard || selected || composeOpen) closeInspector();
        else onClose();
      }
    }}>
      <header className="workflow-header">
        <div><h1>{displayName}</h1><span>{copy.panel}</span></div>
        <div className="workflow-actions">
          <button aria-pressed={view === "tree"} onClick={() => setView("tree")}>{copy.tree}</button>
          <button aria-pressed={view === "board"} onClick={() => setView("board")}>{copy.board}</button>
          <button onClick={openComposer} disabled={busy}>{copy.newFeature}</button>
          <button onClick={() => void refresh()} disabled={busy}>{copy.refresh}</button>
          <button autoFocus onClick={onClose} disabled={busy}>{copy.close}</button>
        </div>
      </header>
      <div className="workflow-body">
        <div className="workflow-main">
          {snapshot && <div className={`workflow-stage ${view === "board" ? "is-hidden" : ""}`} inert={view === "board"} aria-hidden={view === "board"}>
            <WorkflowTreeCanvas projectPath={projectPath} projectName={projectName} snapshot={snapshot} onAdd={addCard} onEdit={editCard}
              onStart={start} busy={busy} onSelect={select} selectedTicketId={selectedId} onDraft={openComposer} />
          </div>}
          {snapshot && view === "board" && <div className="workflow-board" aria-label={copy.board}>
            {ticketGroups(snapshot.tickets).map((column) => (
              <section key={column.status} className="workflow-column" aria-label={status[column.status]}>
                <h2>{status[column.status]} <span>{column.tickets.length}</span></h2>
                {column.tickets.map((ticket) => <div key={ticket.id}>
                  {card(ticket)}
                  <small>{snapshot.issues.find((issue) => issue.id === ticket.issueId)?.title}</small>
                </div>)}
                {!column.tickets.length && <p>{copy.emptyColumn}</p>}
              </section>
            ))}
          </div>}
          <div className="workflow-feedback">
            {error && <p role="alert" className="workflow-error">{error}</p>}
            {notice && <p role="status" className="workflow-notice">{notice}</p>}
            {!snapshot && !error && <p aria-live="polite">{copy.loading}</p>}
          </div>
        </div>
        {composeOpen && !newCard && !selected && <aside className="workflow-detail workflow-editor" aria-label={copy.newFeature}>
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
        {newCard && <aside className="workflow-detail" aria-label={copy.create}>
          <header><h2>{{ feature: copy.createFeature, issue: copy.createIssue, ticket: copy.createTicket, note: copy.createNote }[newCard.kind]}</h2>
            <button type="button" aria-label={copy.closePanel} onClick={closeInspector} disabled={busy}>×</button></header>
          <WorkflowField label={copy.parent}>{parentTitle}</WorkflowField>
          <form className="workflow-card-form" onSubmit={(event) => { event.preventDefault(); createCard(); }}>
            <label>{copy.title}<input autoFocus required value={newCard.title} onChange={(event) => setNewCard({ ...newCard, title: event.currentTarget.value })} /></label>
            <label>{copy.ticketDescription}<textarea required rows={3} value={newCard.description} onChange={(event) => setNewCard({ ...newCard, description: event.currentTarget.value })} /></label>
            {newCard.kind === "ticket" && <>
              <label>{copy.acceptance}<textarea required rows={3} value={newCard.acceptance} onChange={(event) => setNewCard({ ...newCard, acceptance: event.currentTarget.value })} /></label>
              {!!snapshot?.tickets.length && <fieldset className="workflow-prerequisites">
                <legend>{copy.prerequisites}</legend>
                {snapshot.tickets.map((ticket) => <label key={ticket.id}>
                  <input type="checkbox" checked={newCard.dependsOn.includes(ticket.id)} onChange={(event) => setNewCard({
                    ...newCard,
                    dependsOn: event.currentTarget.checked ? [...newCard.dependsOn, ticket.id] : newCard.dependsOn.filter((id) => id !== ticket.id)
                  })} />
                  <span>{ticket.title} <small>{status[ticket.status]}</small></span>
                </label>)}
              </fieldset>}
            </>}
            <div className="workflow-actions">
              <button type="button" onClick={closeInspector} disabled={busy}>{copy.cancel}</button>
              <button type="submit" className="workflow-primary" disabled={busy || !newCard.title.trim() || !newCard.description.trim() || (newCard.kind === "ticket" && !newCard.acceptance.trim())}>{copy.create}</button>
            </div>
          </form>
        </aside>}
        {selected && (
          <aside className="workflow-detail" aria-label={selected.title}>
            <header><h2>{selected.title}</h2><button type="button" aria-label={language === "zh" ? "关闭 Ticket 详情" : "Close ticket detail"} onClick={() => setSelectedId(null)}>×</button></header>
            <p>{status[selected.status]}</p>
            {selectedBlocked.length > 0 && <p className="workflow-blocked">{copy.pending}：{selectedBlocked.map(nameFor).join("、")}</p>}
            <WorkflowField label={copy.ticketDescription}>{selected.description}</WorkflowField>
            <WorkflowField label={copy.acceptance}>{selected.acceptance}</WorkflowField>
            {selected.status === "in_progress" && (
              <label>{copy.evidence}<textarea rows={4} placeholder={copy.reason} value={evidence} onChange={(event) => setEvidence(event.currentTarget.value)} /></label>
            )}
            {selected.status !== "in_progress" && selected.evidence && <WorkflowField label={copy.evidence}>{selected.evidence}</WorkflowField>}
            <div className="workflow-actions">
              {selected.status === "todo" && <button type="button" className="workflow-primary" onClick={() => start(selected)} disabled={busy || !!selectedBlocked.length}>{copy.start}</button>}
              {selected.status === "in_progress" && <button type="button" className="workflow-primary" onClick={() => decide(selected, "submit")} disabled={busy || !evidence.trim()}>{copy.submit}</button>}
              {selected.status === "in_review" && <>
                <button type="button" onClick={() => decide(selected, "return")} disabled={busy}>{copy.return}</button>
                <button type="button" className="workflow-primary" onClick={() => decide(selected, "accept")} disabled={busy}>{copy.accept}</button>
              </>}
            </div>
          </aside>
        )}
      </div>
    </section>
  );
}

function WorkflowField({ label, children }: { label: string; children: ReactNode }) {
  return <div className="workflow-field"><h3>{label}</h3><p>{children}</p></div>;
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
