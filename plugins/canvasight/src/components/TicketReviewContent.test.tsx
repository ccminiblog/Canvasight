import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { WorkflowTicket, WorkflowSpec } from "../domain/projectWorkflow";
import { TicketDeliveryFiles, TicketReviewEvidence, TicketSpecDetails } from "./WorkflowSpecDetails";

const check = { skill: "verify-task", runId: "green", result: "passed" as const,
  summary: "提交 abcd123。检查读取。检查更新。", path: "work/reports/check.json" };
const envelope = [check.skill, check.summary, check.path].join("\n");
const ticket: WorkflowTicket = { id: "task", issueId: "issue", title: "隔离测试", description: "改权限",
  acceptance: "测试通过", dependsOn: [], status: "in_review", reviewVersion: 1, evidence: envelope,
  skillCheck: check, skillEvents: [{ ...check, action: "skill-check" }] };
const onOpen = vi.fn();
const evidence = (item: WorkflowTicket, spec?: WorkflowSpec) =>
  renderToStaticMarkup(<TicketReviewEvidence ticket={item} spec={spec} onOpen={onOpen} />);

describe("Ticket review content", () => {
  it("displays the check once and puts the tool name in history only", () => {
    const html = evidence(ticket);
    expect(html).toContain("检查通过");
    expect(html).toContain("本轮检查报告");
    expect(html.match(/检查读取。/g)).toHaveLength(1);
    expect(html).toContain("<code>abcd123</code>");
    expect(html).not.toContain("verify-task");
    expect(html).not.toContain("补充验收证据");
    const history = renderToStaticMarkup(<TicketSpecDetails part="history" ticket={ticket} specs={[]} busy={false}
      onAction={vi.fn()} onOpen={onOpen} onOpenSpec={vi.fn()} />);
    expect(history).toContain("verify-task");
    expect(history).not.toContain("检查读取。");
    expect(history).not.toContain(check.path);
  });

  it("preserves manual evidence and text next to the generated envelope", () => {
    const mixed = evidence({ ...ticket, evidence: "人工复核 A\n" + envelope + "\n人工复核 B" });
    expect(mixed).toContain("人工复核 A\n人工复核 B");
    expect(mixed).toContain("补充验收证据");
    expect(mixed.match(/检查更新。/g)).toHaveLength(1);
    const manual = evidence({ ...ticket, skillCheck: undefined, skillEvents: [], evidence: "手动实测结果" });
    expect(manual).toContain("手动实测结果");
    expect(manual).not.toContain("检查通过");
    expect(evidence({ ...ticket, evidence: "独立评语中的 " + check.path })).toContain("独立评语中的");
  });

  it("distinguishes an earlier result from a check for the active review", () => {
    expect(evidence({ ...ticket, status: "in_progress" })).toContain("已退回，需重新检查");
    expect(evidence({ ...ticket, status: "in_progress", skillCheck: { ...check, result: "failed" } })).toContain("检查失败");
    const spec = { id: "s", parentId: "issue", title: "范围", version: 2, revisions: [] };
    const old = evidence({ ...ticket, specBinding: { specId: "s", version: 1 }, skillCheck: { ...check, specVersion: 1 } }, spec);
    expect(old).toContain("旧版规格的检查");
    expect(old).toContain("历史检查报告");
    expect(old).not.toContain("本轮检查报告");
  });

  it("surfaces docs and supporting evidence and deduplicates delivered paths", () => {
    const files = ["src/a/file.ts", "src/b/file.ts", "docs/criteria.md", "artifacts/reports/browser.json", "docs/criteria.md", check.path];
    const data: WorkflowTicket = { ...ticket, skillEvents: files.map((path, i) =>
      ({ path, action: "skill-output", runId: String(i), skill: "builder", summary: "说明 " + i })) };
    const html = renderToStaticMarkup(<TicketDeliveryFiles ticket={data} onOpen={onOpen} />);
    expect(html).toContain('class="ticket-review-file-count">4<');
    expect(html.slice(0, html.indexOf("<details"))).toContain("criteria.md");
    expect(html.slice(0, html.indexOf("<details"))).toContain("browser.json");
    expect(html).toContain("其余 2 个文件");
    expect(html).toContain("src/a/ · 说明 0");
    expect(html).toContain("src/b/ · 说明 1");
    expect(html).toContain("说明 4");
    expect(html).not.toContain("说明 2");
    expect(html).not.toContain(check.path);
  });
});
