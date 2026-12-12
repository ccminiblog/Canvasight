import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../scripts/skill-workflow.mjs", import.meta.url));
const server = fileURLToPath(new URL("../mcp/server.mjs", import.meta.url));

test("Skill artifacts follow the original Ticket with or without a Spec binding", async ({ onTestFinished }) => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), "canvasight-ticket-cli-"));
  const home = path.join(project, ".git", "isolated-daemon");
  const env = { ...process.env, CANVASIGHT_HOME: home, CANVASIGHT_CODEX_NATIVE: "0", CODEX_THREAD_ID: "" };
  assert.equal(spawnSync("git", ["init", "--quiet", project]).status, 0);
  onTestFinished(async () => {
    spawnSync(process.execPath, [server, "--stop-daemon", "--canvasight-home=" + home], { env });
    await fs.rm(project, { recursive: true, force: true });
  });

  const issue = "workflow-issue-parent";
  const card = id => ({ id: "workflow-ticket-" + id, issueId: issue, title: id, description: "Build " + id,
    acceptance: "Verify " + id, dependsOn: [], status: "todo" });
  const original = card("original");
  const bound = card("bound");
  const spec = { id: "workflow-spec-1", parentId: issue, title: "Approved", version: 1,
    revisions: [{ title: "Approved", version: 1, body: "Frozen body", hash: "frozen-hash" }] };
  const dir = ".scratch/feature/issues";
  const file = dir + "/01-original.md";
  const pinnedFile = dir + "/02-pinned.md";
  const alias = dir + "/03-copy.md";
  bound.specBinding = { specId: spec.id, version: 1, path: pinnedFile };
  const declaration = (id, parent = issue) => `# Ticket\n\n**Canvasight Ticket:** \`${id}\`\n\n**Parent Issue:** \`${parent}\`\n`;
  const write = (relative, body) => fs.writeFile(path.join(project, relative), body);
  await fs.mkdir(path.join(project, ".scatter"));
  await fs.mkdir(path.join(project, dir), { recursive: true });
  await write(file, declaration(original.id));
  await write(pinnedFile, declaration(bound.id));
  await write(".scatter/workflow.json", JSON.stringify({ version: 1, revision: 0, receipts: [], specs: [spec],
    features: [{ id: "feature", title: "Feature" }], issues: [{ id: issue, featureId: "feature", title: "Issue" }],
    tickets: [original, bound] }));
  function run(args, success = true) {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: "utf8", timeout: 20000 });
    assert.equal(result.status, success ? 0 : 1, result.stderr);
    return success ? JSON.parse(result.stdout) : result.stderr;
  }

  await write(alias, declaration(bound.id));
  assert.match(run(["start", alias], false), /different source path/);
  await write(file, declaration(original.id, "workflow-issue-wrong"));
  assert.match(run(["start", file], false), /parent Issue/);
  await write(file, declaration(original.id));
  assert.match(run(["start", file, "--version", "0"], false), /no bound Spec/);
  assert.equal(run(["start", file]).handoff.ticket.title, original.title);
  assert.equal(run(["start", file]).handoff.approvedSpec, undefined);
  await write(alias, declaration(original.id));
  assert.match(run(["status", alias], false), /different source path/);
  const output = run(["output", file, file]);
  assert.equal(output.latest.kind, "output");
  assert.equal("specVersion" in output.latest, false);
  const checkArgs = ["check", file, "--run-id", "proof", "--", process.execPath, "-e", "console.log('verified')"];
  const checked = run(checkArgs);
  assert.equal(checked.status, "in_review");
  const report = JSON.parse(await fs.readFile(path.join(project, checked.check.path), "utf8"));
  assert.equal("specVersion" in report, false);
  assert.equal("specId" in report, false);
  assert.equal(report.ticketId, original.id);
  assert.equal(run(checkArgs).check.reviewVersion, 1);
  assert.equal(run(["record-check", file, checked.check.path]).check.reviewVersion, 1);
  const finished = run(["status", file]);
  assert.equal(finished.skillEvents.length, 3);
  assert.equal(finished.specBinding, undefined);

  assert.match(run(["start", pinnedFile, "--version", "0"], false), /workflow_spec_stale/);
  const claimed = run(["start", pinnedFile, "--version", "1"]);
  assert.equal(claimed.handoff.approvedSpec.body, "Frozen body");
  assert.equal(claimed.latest.specVersion, 1);
  assert.match(run(["record-check", pinnedFile, checked.check.path], false), /different Ticket/);
}, 30000);
