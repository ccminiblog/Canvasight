import type { Attachment } from "../../shared/types";

export const ticketStatuses = ["todo", "in_progress", "in_review", "accepted"] as const;

export type TicketStatus = (typeof ticketStatuses)[number];

interface WorkflowCard {
  id: string;
  title: string;
  description: string;
}

export interface WorkflowIssue extends WorkflowCard {
  featureId: string;
}

export interface WorkflowTicket extends WorkflowCard {
  issueId: string;
  acceptance: string;
  dependsOn: string[];
  status: TicketStatus;
  evidence?: string;
  reviewVersion?: number;
  specBinding?: { specId: string; version: number; path?: string };
  skillSource?: { path: string };
  decisions?: Array<WorkflowLocalActor & {
    action: "ack" | "accept" | "return"; fromVersion?: number; toVersion?: number;
    specVersion?: number; reviewVersion?: number; evidence?: string;
  }>;
  skillRun?: WorkflowSkillRun;
  skillEvents?: Array<WorkflowSkillRun & { action: "skill-start" | "skill-output" | "skill-check"; result?: "failed" | "passed" }>;
  skillCheck?: WorkflowSkillRun & { result: "failed" | "passed" };
}

export interface WorkflowSkillRun {
  runId: string;
  skill: string;
  specVersion?: number;
  path?: string;
  summary?: string;
}

export interface WorkflowLocalActor {
  account: string;
  sessionId: string;
  at: string;
}

export interface WorkflowSpecText {
  title: string;
  path?: string;
  body: string;
  hash: string;
}

export interface WorkflowSpec {
  id: string;
  parentId: string;
  title: string;
  path?: string;
  version: number;
  draft?: WorkflowSpecText;
  revisions: Array<WorkflowSpecText & { version: number; approval?: WorkflowLocalActor }>;
}

export interface WorkflowAsset {
  id: string;
  parentId: string;
  attachment: Attachment;
}

export interface WorkflowGroup {
  id: string;
  title: string;
  description: string;
  memberIds: string[];
}

export interface FeatureDraft {
  title: string;
  description: string;
  issues: Array<{
    title: string;
    description: string;
    tickets: Array<{
      key: string;
      title: string;
      description: string;
      acceptance: string;
      dependsOn?: string[];
    }>;
  }>;
}

export interface WorkflowSnapshot {
  revision?: number;
  project?: { title?: string; description?: string };
  features: WorkflowCard[];
  issues: WorkflowIssue[];
  tickets: WorkflowTicket[];
  notes?: Array<WorkflowCard & { parentId: string }>;
  specs?: WorkflowSpec[];
  assets?: WorkflowAsset[];
  groups?: WorkflowGroup[];
  draft?: { requestId: string; feature: FeatureDraft } | null;
}

export type WorkflowDecision = "submit" | "accept" | "return";
export type WorkflowCardKind = "feature" | "issue" | "ticket" | "note";
export type WorkflowCardText = { title?: string; description?: string; acceptance?: string; dependsOn?: string[] };
export type WorkflowChange = { expectedRevision?: number } & (
  | { action: "sync-spec"; specId: string; parentId: string; title: string; body: string; path?: string; baseVersion?: number; baseDraftHash?: string }
  | { action: "approve-spec"; specId: string; baseVersion: number; draftHash: string }
  | { action: "bind-spec"; ticketId: string; specId: string; version: number }
  | { action: "ack-spec"; ticketId: string; specId: string; version: number; baseVersion: number }
  | { action: "add-assets"; requestId: string; parentId?: string; attachments: Attachment[] }
  | { action: "replace-asset"; assetId: string; attachment: Attachment }
  | { action: "remove-asset"; assetId: string }
  | { action: "group-cards"; requestId: string; title: string; memberIds: string[] }
  | { action: "ungroup-cards"; ids: string[] }
  | { action: "edit-group"; groupId: string; title?: string; description?: string }
  | { action: "set-groups"; base: WorkflowGroup[]; groups: WorkflowGroup[] }
  | { action: "set-assets"; base: WorkflowAsset[]; assets: WorkflowAsset[]; baseGroups?: WorkflowGroup[]; groups?: WorkflowGroup[] }
  | { action: "add-card"; requestId: string; kind: WorkflowCardKind; parentId?: string; title: string; description: string; acceptance?: string; dependsOn?: string[]; inline?: boolean }
  | { action: "undo-add-card" | "redo-add-card"; kind: WorkflowCardKind; cardId: string }
  | { action: "edit-card"; kind: WorkflowCardKind | "project"; cardId: string; base: WorkflowCardText; changes: WorkflowCardText }
  | { action: "commit"; requestId: string; feature: FeatureDraft }
  | { action: "discard"; requestId: string }
  | { action: "submit"; ticketId: string; evidence: string; specVersion?: number }
  | { action: "accept" | "return"; ticketId: string; reviewVersion: number; specVersion?: number }
);

export function pendingDependencies(ticket: WorkflowTicket, tickets: WorkflowTicket[]): string[] {
  const accepted = new Set(tickets.filter((candidate) => candidate.status === "accepted").map((candidate) => candidate.id));
  return ticket.dependsOn.filter((id) => !accepted.has(id));
}

/** Resolve a Markdown file reference relative to the document. Only project-local paths can be registered artifacts. */
export function specRelativePath(sourcePath: string | undefined, href: string): string | undefined {
  let decoded: string;
  try { decoded = decodeURIComponent(href.split(/[?#]/, 1)[0]); } catch { return; }
  if (!decoded || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(decoded) || /[\\\u0000-\u001f\u007f]/u.test(decoded)) return;
  const parts = sourcePath?.split("/").slice(0, -1) ?? [];
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) return;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/") || undefined;
}

export function isSkillTicket(ticket: WorkflowTicket) {
  return Boolean(ticket.skillSource || ticket.skillRun || ticket.skillCheck);
}

/** An accepted ticket retains the baseline of its historical acceptance. */
export function specGate(ticket: WorkflowTicket, spec: WorkflowSpec | undefined): "pending" | "stale" | undefined {
  const binding = ticket.specBinding;
  if (!binding || ticket.status === "accepted") return;
  if (!spec?.version) return "pending";
  if (binding.version !== spec.version) return "stale";
}

export function canStartTicket(ticket: WorkflowTicket, tickets: WorkflowTicket[], specs?: WorkflowSpec[]) {
  return ticket.status === "todo" && Boolean(ticket.acceptance.trim())
    && !pendingDependencies(ticket, tickets).length
    && !specGate(ticket, specs?.find(candidate => candidate.id === ticket.specBinding?.specId));
}

export function ticketProgress(tickets: WorkflowTicket[]) {
  const total = tickets.length;
  const accepted = tickets.filter((ticket) => ticket.status === "accepted").length;
  const complete = total > 0 && accepted === total;
  const started = tickets.some((ticket) => ticket.status !== "todo");
  return { total, accepted, complete, started };
}

export function ticketGroups(tickets: WorkflowTicket[]) {
  return ticketStatuses.map((status) => ({
    status,
    tickets: tickets.filter((ticket) => ticket.status === status)
  }));
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function parseFeatureDraft(source: string, allowEmptyFields = false): FeatureDraft | null {
  const isText = (value: unknown): value is string => typeof value === "string" && (allowEmptyFields || nonempty(value));
  let feature: Record<string, unknown> | null;
  try {
    feature = record(JSON.parse(source));
  } catch {
    return null;
  }
  if (!feature || !isText(feature.title) || !isText(feature.description) || !Array.isArray(feature.issues) || !feature.issues.length) return null;

  const issues: FeatureDraft["issues"] = [];
  for (const entry of feature.issues) {
    const issue = record(entry);
    if (!issue || !isText(issue.title) || !isText(issue.description) || !Array.isArray(issue.tickets) || !issue.tickets.length) return null;
    const tickets: FeatureDraft["issues"][number]["tickets"] = [];
    for (const item of issue.tickets) {
      const ticket = record(item);
      if (!ticket || !isText(ticket.key) || !isText(ticket.title) || !isText(ticket.description) || !isText(ticket.acceptance)) return null;
      const dependencies = ticket.dependsOn;
      if (dependencies !== undefined && (!Array.isArray(dependencies) || !dependencies.every(nonempty))) return null;
      tickets.push({
        key: ticket.key,
        title: ticket.title,
        description: ticket.description,
        acceptance: ticket.acceptance,
        ...(dependencies === undefined ? {} : { dependsOn: dependencies })
      });
    }
    issues.push({ title: issue.title, description: issue.description, tickets });
  }
  return { title: feature.title, description: feature.description, issues };
}
