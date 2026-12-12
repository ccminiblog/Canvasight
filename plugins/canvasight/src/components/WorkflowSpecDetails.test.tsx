import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowSpec, WorkflowTicket } from "../domain/projectWorkflow";
import { SpecDetails, TicketSpecDetails } from "./WorkflowSpecDetails";

const actor = { account: "test-local-account", sessionId: "fixture-review-session", at: "2026-12-12T04:00:00.000Z" };
const spec: WorkflowSpec = {
  id: "spec", parentId: "issue", title: "A new contract", version: 2,
  revisions: [
    { title: "Original contract", body: "[Ticket A](issues/01-a.md)", hash: "one", version: 1, path: ".scratch/a/spec.md", approval: actor },
    { title: "A new contract", body: "New text", hash: "two", version: 2 }
  ]
};
const ticket: WorkflowTicket = {
  id: "a", issueId: "issue", title: "Ticket A", description: "", acceptance: "Runs", dependsOn: [], status: "accepted",
  specBinding: { specId: spec.id, version: 1 },
  decisions: [{ action: "ack", fromVersion: 0, toVersion: 1, ...actor }, { action: "accept", specVersion: 1, reviewVersion: 2, evidence: "verified output", ...actor }]
};

describe("workflow spec and review history", () => {
  it("opens the pinned revision and presents its links, working file and approval provenance", () => {
    const html = renderToStaticMarkup(<SpecDetails spec={spec} initialVersion={1} tickets={[ticket]} busy={false}
      onReference={vi.fn()} onAction={vi.fn()} onOpen={vi.fn()} onSelectTicket={vi.fn()} onClose={vi.fn()} />);
    expect(html).toContain('open=""><summary>v1 · Original contract</summary>');
    expect(html).toContain("当前工作文件 · .scratch/a/spec.md");
    expect(html).toContain("test-local-account");
    expect(html).toContain("fixture-review-session");
    expect(html).toContain(actor.at);
    expect(html).toContain('class="workflow-inline-link">Ticket A</button>');
  });

  it("labels an accepted ticket with the pinned title and exposes acknowledgment and review evidence", () => {
    const html = renderToStaticMarkup(<TicketSpecDetails ticket={ticket} specs={[spec]} busy={false}
      onAction={vi.fn()} onOpen={vi.fn()} onOpenSpec={vi.fn()} />);
    expect(html).toContain("Original contract · v1");
    expect(html).toContain("确认版本 · v0 → v1");
    expect(html).toContain("通过验收");
    expect(html).toContain("验收轮次 2");
    expect(html).toContain("verified output");
    expect(html).toContain("test-local-account");
  });
});
