import { useId, useMemo, type ReactNode } from "react";
import { MarkdownManager } from "@tiptap/markdown";
import { useI18n } from "../lib/i18n";
import { WorkflowArtifactFile } from "./WorkflowArtifactFile";
import { Icon } from "./ui/icon";
export { TicketReviewEvidence, TicketDeliveryFiles } from "./TicketReviewContent";
import { specGate, type WorkflowChange, type WorkflowLocalActor, type WorkflowSpec, type WorkflowSpecText, type WorkflowTicket } from "../domain/projectWorkflow";

type Action = (change: WorkflowChange) => void;
type OpenPath = (path: string) => void;

export function ticketSpecMessage(ticket: WorkflowTicket, spec: WorkflowSpec | undefined, zh: boolean) {
  if (!ticket.specBinding) return "";
  const gate = specGate(ticket, spec);
  if (gate === "pending") return zh ? "等待规格批准" : "Waiting for spec approval";
  if (gate === "stale") return (zh ? "规格待确认" : "Spec changed") + " · v" + ticket.specBinding.version + " → v" + spec!.version;
  const pinned = spec?.revisions.find(revision => revision.version === ticket.specBinding!.version);
  return (pinned?.title ?? spec?.title ?? "Spec") + " · v" + ticket.specBinding.version;
}

export function skillCheckMessage(ticket: WorkflowTicket, zh: boolean) {
  const check = ticket.skillCheck;
  if (check && check.specVersion === ticket.specBinding?.version) {
    if (check.result === "failed") return zh ? "检查失败 · 修正后重跑" : "Check failed · fix and rerun";
    if (ticket.status === "accepted") return zh ? "检查通过 · 已验收" : "Checks passed · accepted";
    if (ticket.status === "in_review") return zh ? "检查通过 · 待人工验收" : "Checks passed · awaiting human review";
    return zh ? "已退回 · 重新检查" : "Returned · rerun checks";
  }
  if (ticket.status === "in_progress" && (ticket.skillRun || ticket.skillSource)) return zh ? "等待检查" : "Awaiting checks";
  return "";
}

function LocalActor({ actor }: { actor: WorkflowLocalActor }) {
  const zh = useI18n().language === "zh";
  const stamp = new Date(actor.at);
  return <small className="workflow-local-actor">
    {zh ? "本地账户" : "Local account"} {actor.account} · <time dateTime={actor.at}>{Number.isNaN(stamp.getTime()) ? actor.at : stamp.toLocaleString(zh ? "zh-CN" : "en")}</time>
    <br />{zh ? "会话" : "Session"} {actor.sessionId}
  </small>;
}

function FileButton({ path, onOpen, workingCopy }: { path?: string; onOpen: OpenPath; workingCopy?: boolean }) {
  const zh = useI18n().language === "zh";
  return path ? <button title={(zh ? "在文件夹中定位 " : "Reveal in folder ") + path} className="workflow-file-link nodrag nopan" type="button" onClick={() => onOpen(path)}>{workingCopy && (zh ? "当前工作文件 · " : "Working file · ")}{path}</button> : null;
}

type SpecReferenceHandler = (sourcePath: string | undefined, href: string) => void;
const specMarkdown = new MarkdownManager({ extensions: [] }).instance;

// Preserve the archived Markdown text while making its actual file links actionable. Code spans remain literal.
function SpecBody({ version, onReference }: { version: WorkflowSpecText; onReference: SpecReferenceHandler }) {
  const tokens = useMemo(() => specMarkdown.Lexer.lexInline(version.body), [version.body]);
  const values: ReactNode[] = tokens.map((token, index) => {
    if (token.type !== "link" || !("href" in token) || typeof token.href !== "string" || /^[a-z][a-z0-9+.-]*:/i.test(token.href)) return token.raw;
    const href = token.href;
    return <button key={index} type="button" className="workflow-inline-link" onClick={() => onReference(version.path, href)}>{String(token.text)}</button>;
  });
  return <div className="workflow-spec-text">{values}</div>;
}

function SpecDiff({ previous, next, oldLabel, newLabel }: {
  previous?: WorkflowSpecText; next: WorkflowSpecText; oldLabel: string; newLabel: string;
}) {
  const { language } = useI18n();
  const old = previous ? [previous.title, previous.path ?? "", ...previous.body.split("\n")] : [];
  const current = [next.title, next.path ?? "", ...next.body.split("\n")];
  let first = 0;
  while (first < old.length && first < current.length && old[first] === current[first]) first++;
  let last = 0;
  while (last < old.length - first && last < current.length - first && old[old.length - 1 - last] === current[current.length - 1 - last]) last++;
  if (first === old.length && first === current.length) return null;
  return <details className="workflow-spec-diff">
    <summary>{language === "zh" ? "查看差异" : "View changes"} · {oldLabel} → {newLabel}</summary>
    {old.length > first + last && <pre><del>{old.slice(first, old.length - last).join("\n")}</del></pre>}
    {current.length > first + last && <pre><ins>{current.slice(first, current.length - last).join("\n")}</ins></pre>}
  </details>;
}

export function SpecDetails({ spec, initialVersion, onReference, unsaved, tickets, busy, onAction, onOpen, onSelectTicket, onClose }: {
  spec: WorkflowSpec; initialVersion?: number; onReference: SpecReferenceHandler; unsaved?: {title: string; body: string} | null; tickets: WorkflowTicket[]; busy: boolean; onAction: Action; onOpen: OpenPath;
  onSelectTicket: (ticket: WorkflowTicket) => void; onClose: () => void;
}) {
  const zh = useI18n().language === "zh";
  const latest = spec.revisions.find(revision => revision.version === spec.version);
  const linked = tickets.filter(ticket => ticket.specBinding?.specId === spec.id);
  return <aside className="workflow-detail" aria-label={zh ? "规格详情" : "Spec details"}>
    <header><h2>{spec.draft?.title ?? spec.title}</h2><button type="button" aria-label={zh ? "关闭规格详情" : "Close spec details"} onClick={onClose}>×</button></header>
    <p>{spec.version ? (zh ? "已批准" : "Approved") + " · v" + spec.version : (zh ? "尚未批准" : "Awaiting approval")}</p>
    {unsaved && <section className="workflow-spec-section">
      <h3>{zh ? "本次未保存的修改" : "Your unsaved changes"}</h3>
      <strong>{unsaved.title}</strong>
      <textarea aria-label={zh ? "可复制的未保存正文" : "Unsaved text to copy"} value={unsaved.body} rows={4} readOnly />
    </section>}
    {spec.draft && <section className="workflow-spec-section">
      <h3>{zh ? "待批准草稿" : "Draft awaiting approval"}</h3>
      <FileButton path={spec.draft.path} onOpen={onOpen} workingCopy />
      <SpecBody version={spec.draft} onReference={onReference} />
      <SpecDiff previous={latest} next={spec.draft} oldLabel={"v" + spec.version} newLabel={"v" + (spec.version + 1)} />
      <button type="button" className="workflow-primary" disabled={busy || !spec.draft.body.trim()}
        onClick={() => onAction({ action: "approve-spec", specId: spec.id, baseVersion: spec.version, draftHash: spec.draft!.hash })}>
        {zh ? "批准规格" : "Approve spec"} v{spec.version + 1}
      </button>
    </section>}
    {[...spec.revisions].reverse().map(version => <details key={version.version} className="workflow-spec-diff" open={version.version === initialVersion}>
      <summary>v{version.version} · {version.title}</summary>
      {version.approval && <LocalActor actor={version.approval} />}
      <FileButton path={version.path} onOpen={onOpen} workingCopy /><SpecBody version={version} onReference={onReference} />
    </details>)}
    {linked.length > 0 && <section className="workflow-spec-section"><h3>{zh ? "关联 Ticket" : "Linked tickets"}</h3>
      {linked.map(ticket => <button type="button" key={ticket.id} onClick={() => onSelectTicket(ticket)}>{ticket.title} · v{ticket.specBinding!.version}</button>)}
    </section>}
  </aside>;
}

export function TicketSpecDetails({ ticket, specs, busy, onAction, onOpen, onOpenSpec, part }: {
  ticket: WorkflowTicket; specs: WorkflowSpec[]; busy: boolean; onAction: Action; onOpen: OpenPath;
  onOpenSpec: (spec: WorkflowSpec, version: number) => void; part?: "binding" | "history";
}) {
  const zh = useI18n().language === "zh";
  const baselineHeadingId = useId();
  const binding = ticket.specBinding;
  const spec = specs.find(item => item.id === binding?.specId);
  const pinned = spec?.revisions.find(revision => revision.version === binding?.version);
  const latest = spec?.revisions.find(revision => revision.version === spec.version);
  const stale = specGate(ticket, spec) === "stale";
  const events = ticket.skillEvents ?? [];
  return <>
    {part !== "history" && (binding || (ticket.status === "todo" && specs.length > 0)) && <section className="workflow-spec-section ticket-review-binding">
      <h3 id={baselineHeadingId}>{zh ? "规格依据" : "Spec baseline"}</h3>
      {binding && <>
        <button type="button" disabled={!spec} onClick={() => spec && onOpenSpec(spec, binding.version)}>
          {pinned?.title ?? spec?.title ?? binding.specId} · v{binding.version}
        </button>
        {spec && stale && latest && <>
          <p className="workflow-blocked">{ticketSpecMessage(ticket, spec, zh)}</p>
          <SpecDiff previous={pinned} next={latest} oldLabel={"v" + binding.version} newLabel={"v" + spec.version} />
          <button type="button" disabled={busy} onClick={() => onAction({ action: "ack-spec", ticketId: ticket.id,
            specId: spec.id, baseVersion: binding.version, version: spec.version })}>
            {zh ? "已核对，采用" : "Acknowledge"} v{spec.version}
          </button>
        </>}
        {(pinned?.path || binding.path) && <details className="ticket-review-disclosure">
          <summary>{zh ? "规格与任务文件" : "Spec and ticket files"}</summary>
          {pinned?.path && <WorkflowArtifactFile path={pinned.path} label={zh ? "当前规格工作文件" : "Current spec working file"} onOpen={onOpen} />}
          {binding.path && <WorkflowArtifactFile path={binding.path} label={zh ? "任务说明" : "Ticket source"} onOpen={onOpen} />}
        </details>}
      </>}
      {!binding && <div className="workflow-spec-picker">
        <select className="ticket-inspector-field" aria-labelledby={baselineHeadingId} value="" disabled={busy} onChange={event => {
          const chosen = specs.find(item => item.id === event.target.value);
          if (chosen) onAction({ action: "bind-spec", ticketId: ticket.id, specId: chosen.id, version: chosen.version });
        }}><option value="">{zh ? "选择要绑定的规格…" : "Choose a spec…"}</option>
          {specs.map(item => <option value={item.id} key={item.id}>{item.draft?.title ?? item.title} · {item.version ? "v" + item.version : (zh ? "草稿" : "Draft")}</option>)}
        </select>
        <Icon name="chevron-down-md" size={16} />
      </div>}
    </section>}
    {part !== "binding" && Boolean(ticket.decisions?.length) && <details className="ticket-review-disclosure ticket-review-history">
      <summary>{zh ? "版本确认与验收记录" : "Acknowledgments and reviews"} · {ticket.decisions!.length}</summary>
      <ol className="ticket-review-history__events">{[...ticket.decisions!].reverse().map((decision, index) => (
        <li key={index}>
          <strong>{decision.action === "ack" ? (zh ? "确认版本" : "Acknowledged") + " · v" + decision.fromVersion + " → v" + decision.toVersion
            : (decision.action === "accept" ? (zh ? "通过验收" : "Accepted") : (zh ? "退回开发" : "Returned"))}</strong>
          {decision.specVersion !== undefined && " · v" + decision.specVersion}
          {decision.reviewVersion !== undefined && " · " + (zh ? "验收轮次 " : "Review ") + decision.reviewVersion}
          <LocalActor actor={decision} />
          {decision.evidence && (decision.reviewVersion !== ticket.reviewVersion || decision.evidence !== ticket.evidence) &&
            <p>{decision.evidence}</p>}
        </li>
      ))}</ol>
    </details>}
    {part !== "binding" && (events.length > 0 || ticket.skillRun) && <details className="ticket-review-disclosure ticket-review-history">
      <summary>{zh ? "执行记录" : "Activity"} · {events.length || 1}</summary>
      <ol className="ticket-review-history__events">{[...(events.length ? events : [{ ...ticket.skillRun!, action: "skill-start" as const }])].reverse().map(event => {
        const isCheck = event.action === "skill-check";
        const latestCheck = isCheck && event.runId === ticket.skillCheck?.runId;
        const fileInDelivery = event.action === "skill-output";
        const showFile = event.path && !fileInDelivery && !latestCheck && event.path !== binding?.path;
        return <li key={event.action + ":" + event.runId}>
          <strong>{event.action === "skill-start" ? (zh ? "开始开发" : "Started work")
            : fileInDelivery ? (zh ? "提交文件" : "Delivered file")
            : event.result === "passed" ? (zh ? "检查通过" : "Checks passed") : (zh ? "检查失败" : "Checks failed")}</strong>
          <small>{event.skill}{event.specVersion !== undefined && " · v" + event.specVersion}</small>
          {fileInDelivery && event.path && <span title={event.path}>{event.path.split("/").pop()}</span>}
          {!latestCheck && event.summary && <p>{event.summary}</p>}
          {showFile && <WorkflowArtifactFile path={event.path!} onOpen={onOpen} />}
        </li>;
      })}</ol>
    </details>}
  </>;
}
