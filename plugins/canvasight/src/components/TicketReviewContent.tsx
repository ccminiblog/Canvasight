import { useI18n } from "../lib/i18n";
import { isSkillTicket, specGate, type WorkflowSpec, type WorkflowTicket } from "../domain/projectWorkflow";
import { Icon } from "./ui/icon";
import { WorkflowArtifactFile } from "./WorkflowArtifactFile";

type OpenPath = (path: string) => void;
type TicketFile = { path: string; summary?: string };

function currentEvidence(ticket: WorkflowTicket) {
  const text = ticket.evidence?.trim();
  if (!text || !ticket.skillCheck) return text;
  const { skill, summary, path } = ticket.skillCheck;
  if (!summary || !path) return text;
  // The daemon embeds these exact three lines when submitting a passing check. Preserve any
  // separate human note, including evidence stored alongside that generated block.
  const envelope = `\n${skill}\n${summary}\n${path}\n`;
  return (`\n${text}\n`).replace(envelope, "\n").trim();
}

export function TicketReviewEvidence({ ticket, onOpen, spec }: {
  ticket: WorkflowTicket; onOpen: OpenPath; spec?: WorkflowSpec;
}) {
  const zh = useI18n().language === "zh";
  const check = ticket.skillCheck;
  const evidence = currentEvidence(ticket);
  // Manual evidence is already in the editable form when the Ticket is being worked on.
  if (!check && (!evidence || (ticket.status === "in_progress" && !isSkillTicket(ticket)))) return null;
  const current = !!check && !specGate(ticket, spec) && check.specVersion === ticket.specBinding?.version;
  const returned = check?.result === "passed" && ticket.status === "in_progress";
  const tone = !current ? "neutral" : returned ? "warning" : check?.result === "failed" ? "negative" : "positive";
  const result = !current ? (zh ? "旧版规格的检查" : "Previous spec check")
    : returned ? (zh ? "已退回，需重新检查" : "Returned for a new check")
    : check?.result === "passed" ? (zh ? "检查通过" : "Checks passed") : (zh ? "检查失败" : "Checks failed");
  const summary = check?.summary?.trim() || "";
  const commit = /^(?:提交|commit)\s+([0-9a-f]{7,40})[。.:：]\s*/i.exec(summary);
  const text = commit ? summary.slice(commit[0].length) : summary;
  const facts = text.split(/\r?\n|(?<=[。！？])/u).map(item => item.trim()).filter(Boolean);
  return <section className="ticket-review-evidence">
    {check && <div className="ticket-review-result" data-tone={tone}>
      <div className="ticket-review-result__heading">
        <Icon name={tone === "positive" ? "check-circle" : tone === "neutral" ? "clock" : "warning-wrap"} size={18} />
        <h3>{result}</h3>
        {(commit || check.specVersion !== undefined) && <small>
          {commit && <>{zh ? "提交" : "Commit"} <code>{commit[1]}</code></>}
          {commit && check.specVersion !== undefined && " · "}
          {check.specVersion !== undefined && <>{zh ? "规格" : "Spec"} v{check.specVersion}</>}
        </small>}
      </div>
      {facts.length === 1 && <p className="ticket-review-summary">{facts[0]}</p>}
      {facts.length > 1 && <ul className="ticket-review-facts">{facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul>}
      {check.path && <WorkflowArtifactFile path={check.path} label={current && !returned
        ? (zh ? "本轮检查报告" : "Check report") : (zh ? "历史检查报告" : "Previous check report")} onOpen={onOpen} />}
    </div>}
    {evidence && <div className="ticket-review-manual">
      <h3>{check ? (zh ? "补充验收证据" : "Additional review evidence") : (zh ? "验收证据" : "Review evidence")}</h3>
      <p className="ticket-review-summary">{evidence}</p>
    </div>}
  </section>;
}

export function TicketDeliveryFiles({ ticket, onOpen }: { ticket: WorkflowTicket; onOpen: OpenPath }) {
  const zh = useI18n().language === "zh";
  const files = new Map<string, TicketFile>();
  for (const event of ticket.skillEvents ?? []) {
    if (event.action === "skill-output" && event.path && event.path !== ticket.skillCheck?.path) {
      files.set(event.path, { path: event.path, summary: event.summary });
    }
  }
  if (!files.size) return null;

  const all = [...files.values()];
  const basename = (path: string) => path.split("/").pop() ?? path;
  const document = all.find(file => /(?:^|\/)docs?\//i.test(file.path) && /\.(?:md|markdown|pdf|docx?)$/i.test(file.path));
  const proof = all.find(file => /(?:^|\/)(?:reports|evidence)\//i.test(file.path) && file !== document);
  const ordered = [...new Set([document, proof, ...all].filter((file): file is TicketFile => !!file))];
  const counts = new Map<string, number>();
  for (const { path } of ordered) counts.set(basename(path), (counts.get(basename(path)) ?? 0) + 1);

  const fileRow = (file: TicketFile) => {
    const directory = (counts.get(basename(file.path)) ?? 0) > 1
      ? file.path.slice(0, file.path.length - basename(file.path).length) : undefined;
    let label: string | undefined;
    if (file === document) label = file.summary || (zh ? "交付说明文档" : "Delivery document");
    if (file === proof) label = zh ? "补充验证记录" : "Supporting evidence";
    const description = [directory, file.summary !== label ? file.summary : undefined].filter(Boolean).join(" · ");
    return <WorkflowArtifactFile key={file.path} path={file.path} label={label} description={description} onOpen={onOpen} />;
  };
  const remaining = ordered.slice(2);
  return <section className="ticket-review-files">
    <h3>{zh ? "交付文件" : "Deliverables"} <span className="ticket-review-file-count">{files.size}</span></h3>
    <div className="ticket-review-files__list">{ordered.slice(0, 2).map(fileRow)}</div>
    {remaining.length > 0 && <details className="ticket-review-disclosure ticket-review-more-files">
      <summary>{zh ? `其余 ${remaining.length} 个文件` : `More files (${remaining.length})`}</summary>
      <div className="ticket-review-files__list">{remaining.map(fileRow)}</div>
    </details>}
  </section>;
}
