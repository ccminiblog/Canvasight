import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AssetFileSummary } from "./AssetFileSummary";
import { WorkflowArtifactFile } from "./WorkflowArtifactFile";

describe("native file summaries", () => {
  it("shows the measured attachment size on a canvas file", () => {
    const html = renderToStaticMarkup(<AssetFileSummary name="brief.md" sizeBytes={0} />);
    expect(html).toContain('title="brief.md">brief.md</span>');
    expect(html).toContain("MD · 0 B");
  });

  it("labels a report, retaining the filename and explicit reveal action", () => {
    const path = ".scratch/role-authorization/reports/01-review-b09f908.json";
    const html = renderToStaticMarkup(<WorkflowArtifactFile path={path} label="本轮检查报告" onOpen={vi.fn()} />);
    expect(html).toContain('class="asset-file-name">本轮检查报告</span>');
    expect(html).toContain('class="asset-file-meta">JSON · 01-review-b09f908.json</span>');
    expect(html).toContain(`aria-label="本轮检查报告 · 在文件夹中定位 ${path}"`);
    expect(html).toContain(`class="workflow-artifact-path">${path}</span>`);
  });

  it("uses the file's own name and short description for delivered source files", () => {
    const html = renderToStaticMarkup(<WorkflowArtifactFile path="src/api.py" description="权限检查入口" onOpen={vi.fn()} />);
    expect(html).toContain('class="asset-file-name">api.py</span>');
    expect(html).toContain('class="asset-file-meta">PY · 权限检查入口</span>');
  });
});
