/** Local Markdown tracker adapter for Canvasight. Workflow state is written only by the daemon. */
import { createHash, randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";

const checkout = spawnSync("git", ["rev-parse", "--show-toplevel", "--absolute-git-dir"], { encoding: "utf8" });
if (checkout.status !== 0) throw new Error("Start the Skill in a local Git checkout.");
const [checkoutRoot, gitDirectory] = checkout.stdout.trimEnd().split("\n");
const root = await fs.realpath(checkoutRoot);
process.chdir(root);
const pluginRoot = await fs.realpath(fileURLToPath(new URL("../", import.meta.url)));
const runtime = path.join(gitDirectory, "canvasight-skills");
const home = path.resolve(process.env.CANVASIGHT_HOME || path.join(runtime, "daemon"));
const hash = data => createHash("sha256").update(data).digest("hex");

async function optionalFile(file) {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function saveJson(file, value, exclusive = false) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = file + "." + randomUUID();
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    if (exclusive) await fs.link(temporary, file);
    else await fs.rename(temporary, file);
    return true;
  } catch (error) {
    if (exclusive && error.code === "EEXIST") return false;
    throw error;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function projectRelative(absolute) {
  const relative = path.relative(root, absolute);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Artifacts must stay within the project checkout.");
  }
  return relative.split(path.sep).join("/");
}

async function projectFile(input) {
  if (!input) throw new Error("A project file is required.");
  const absolute = await fs.realpath(path.resolve(root, input));
  if (!(await fs.stat(absolute)).isFile()) throw new Error("Expected a regular project file.");
  return projectRelative(absolute);
}

async function runningDaemon() {
  const state = await optionalFile(path.join(home, "daemon.json"));
  if (!state) return null;
  const origin = new URL(state.origin);
  if (origin.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname)) {
    throw new Error("A local Canvasight daemon is required.");
  }
  let health;
  try {
    const response = await fetch(new URL("/api/health", origin), { signal: AbortSignal.timeout(1500), redirect: "error" });
    if (!response.ok) return null;
    health = await response.json();
  } catch {
    return null;
  }
  if (health.name !== "canvasight" || health.pid !== state.pid || health.origin !== origin.origin ||
      !health.pluginRoot || await fs.realpath(health.pluginRoot) !== pluginRoot) {
    throw new Error("Canvasight's daemon state belongs to another process or plugin build. Select the home of this fork.");
  }
  return state;
}

async function connect() {
  await fs.mkdir(runtime, { recursive: true, mode: 0o700 });
  let daemon = await runningDaemon();
  if (!daemon) {
    const entry = path.join(pluginRoot, "mcp/server.mjs");
    // The MCP entry already coordinates concurrent daemon bootstraps.
    const bootstrap = spawn(process.execPath, [entry, "--canvasight-home=" + home], {
      stdio: ["pipe", "ignore", "ignore"],
      env: { ...process.env, CODEX_THREAD_ID: "" }
    });
    bootstrap.stdin.on("error", error => {
      if (error.code !== "EPIPE") console.error("Unable to initialize Canvasight:", error.message);
    });
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name: "get_canvasight_graph_context", arguments: { projectPath: root }
    } };
    bootstrap.stdin.write(JSON.stringify(call) + "\n");
    try {
      for (let i = 0; i < 70 && !daemon; i++) {
        await delay(100);
        daemon = await runningDaemon();
      }
    } finally {
      bootstrap.stdin.end();
    }
    if (!daemon) throw new Error("Canvasight daemon did not start. Check the fork and CANVASIGHT_HOME.");
  }

  const headers = { "content-type": "application/json", "x-canvasight-token": daemon.token };
  async function request(route, body) {
    const response = await fetch(daemon.origin + route, {
      method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body), redirect: "error"
    });
    const value = await response.json();
    if (!response.ok) {
      const error = new Error([response.status, value.code, value.error?.message || value.message || value.error || response.statusText].filter(Boolean).join(" "));
      error.status = response.status;
      throw error;
    }
    return value;
  }
  const sessionFile = path.join(runtime, "session.json");
  let session = await optionalFile(sessionFile);
  if (session?.startedAt !== daemon.startedAt || session?.projectPath !== root || session?.origin !== daemon.origin) session = null;
  if (session) {
    try {
      const current = await request("/api/sessions/" + encodeURIComponent(session.id));
      if (current.projectPath !== root) session = null;
    } catch (error) {
      if (error.status !== 404) throw error;
      session = null;
    }
  }
  if (!session) {
    const result = await request("/api/sessions", { projectPath: root, language: "zh" });
    session = { id: result.session.sessionId, origin: daemon.origin, projectPath: root, startedAt: daemon.startedAt };
    await saveJson(sessionFile, session);
  }
  const route = "/api/sessions/" + encodeURIComponent(session.id) + "/workflow";
  const workflow = body => request(route, body ? { ...body, projectPath: root } : undefined);
  return { workflow, daemon, session };
}

function markdownTitle(body) {
  const title = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  if (!title) throw new Error("Expected a Markdown title on the first heading.");
  return title;
}
function field(text, name) {
  return text.match(new RegExp("^\\*\\*" + name + ":\\*\\*[ \\t]*([^\\n]*(?:\\n(?!\\s*(?:\\*\\*|[-*] \\[|#))[^\\n]+)*)", "m"))?.[1]?.trim();
}
function stableCode(filename) {
  const code = path.basename(filename).match(/^(\d+)-.+\.md$/)?.[1];
  if (!code) throw new Error("Expected NN-slug.md in the issues directory: " + filename);
  return code;
}

async function resolveTicket(snapshot, file) {
  const registeredPath = ticket => ticket.specBinding ? ticket.specBinding.path : ticket.skillRun?.path;
  const fromPath = snapshot.tickets.find(ticket => registeredPath(ticket) === file);
  const markdown = await fs.readFile(file, "utf8");
  const ticketField = field(markdown, "Canvasight Ticket");
  const issueField = field(markdown, "Parent Issue");
  const id = ticketField?.match(/workflow-ticket-[\w-]+/g);
  const parent = issueField?.match(/workflow-issue-[\w-]+/g);
  const ticket = fromPath ?? snapshot.tickets.find(item => item.id === id?.[0]);
  if (!ticket || (ticketField && (id?.length !== 1 || ticket.id !== id[0])) ||
      (issueField && (parent?.length !== 1 || ticket.issueId !== parent[0]))) {
    throw new Error("Ticket file does not identify the current project Ticket and parent Issue: " + file);
  }
  if (fromPath && ticket.specBinding) return ticket;
  if (ticket.specBinding || (registeredPath(ticket) && registeredPath(ticket) !== file)) {
    throw new Error("This Ticket already has a different source path.");
  }
  // Imported files have a persisted Spec binding. An existing standalone card instead uses
  // its explicit IDs, then the daemon's recorded start path on subsequent invocations.
  stableCode(file);
  if (path.basename(path.dirname(file)) !== "issues" || !id || !parent) {
    throw new Error("An unbound Ticket requires a numbered issues file and explicit Ticket and parent Issue IDs.");
  }
  return ticket;
}

async function parseIssues(specPath) {
  const folder = path.join(path.dirname(specPath), "issues");
  const files = (await fs.readdir(folder)).filter(file => /^\d+-.+\.md$/.test(file)).sort();
  if (!files.length) throw new Error("No numbered Matt Ticket files to sync.");
  const byCode = new Map(files.map(file => [stableCode(file), path.join(folder, file)]));
  if (byCode.size !== files.length) throw new Error("Duplicate ticket number in " + folder);
  return Promise.all(files.map(async file => {
    const ref = await projectFile(path.join(folder, file));
    const content = await fs.readFile(ref, "utf8");
    const title = markdownTitle(content).replace(/^\d+\s*[:：-]\s*/, "");
    const description = field(content, "What to build");
    const acceptance = [...content.matchAll(/^\s*[-*]\s+\[[ xX]\]\s+(.+)$/gm)].map(match => match[1]).join("\n");
    const blocked = field(content, "Blocked by");
    if (!description || !acceptance || !blocked) throw new Error("Missing What to build, Blocked by or acceptance checklist in " + ref);
    let dependsOn = [];
    if (!/^(none\b|无(?:前置|依赖)?(?:$|[（(]))/i.test(blocked)) {
      dependsOn = blocked.split(/[,，、;；\n]/).map(raw => {
        const explicit = raw.match(/workflow-ticket-[\w-]+/)?.[0];
        const number = raw.trim().match(/^[-*#\s`]*(\d+)(?=\D|$)/)?.[1];
        const key = number && [...byCode.keys()].find(code => Number(code) === Number(number));
        if (!explicit && !key) throw new Error("Unresolved prerequisite in " + ref + ": " + raw);
        return explicit || byCode.get(key);
      });
    }
    const ticketId = field(content, "Canvasight Ticket")?.match(/workflow-ticket-[\w-]+/)?.[0];
    const issueId = field(content, "Parent Issue")?.match(/workflow-issue-[\w-]+/)?.[0];
    return { path: ref, title, description, acceptance, dependsOn, ...(ticketId && { ticketId }), ...(issueId && { issueId }) };
  }));
}

function checkBasis(ticket) {
  return {
    baseReviewVersion: ticket.reviewVersion ?? 0,
    baseCheckId: ticket.skillCheck?.runId ?? null,
    baseStatus: ticket.status,
    baseOutputId: ticket.skillEvents?.findLast(event => event.kind === "output")?.runId ?? null
  };
}

function validateReport(report, ticket, version) {
  if (!report || !Number.isInteger(report.exitCode) || !report.runId || !report.skill ||
      report.ticketId !== ticket.id || report.specId !== ticket.specBinding?.specId || report.specVersion !== version) {
    throw new Error("The check report belongs to a different Ticket, Spec version or run.");
  }
  return report;
}

async function runCheck(command, opts, ticket, version, skill, file) {
  if (!command.length) throw new Error("Supply the real verification command after --.");
  const runId = opts["run-id"] || randomUUID();
  if (!/^[\w.-]{1,120}$/.test(runId)) throw new Error("Invalid run ID.");
  const directory = path.join(path.dirname(path.dirname(file)), "reports");
  await fs.mkdir(directory, { recursive: true });
  const physical = await fs.realpath(directory);
  projectRelative(physical);
  const reportPath = path.join(physical, stableCode(file) + "-" + runId + ".json");
  const ref = projectRelative(reportPath);
  async function existingReport() {
    try {
      // Descriptors can contain symlinks. Never read an outside report during a retry.
      await projectFile(reportPath);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    const report = validateReport(await optionalFile(reportPath), ticket, version);
    if (report.runId !== runId || report.skill !== skill || JSON.stringify(report.command) !== JSON.stringify(command)) {
      throw new Error("This report ID has already been used for a different check.");
    }
    return report;
  }
  let report = await existingReport();
  if (!report) {
    if (!["in_progress", "in_review"].includes(ticket.status)) throw new Error("Start this Ticket before running its checks.");
    const result = spawnSync(command[0], command.slice(1), { encoding: "utf8", cwd: root, maxBuffer: 8 * 1024 * 1024 });
    report = {
      runId, ticketId: ticket.id, specId: ticket.specBinding?.specId, specVersion: version, skill, command,
      basis: checkBasis(ticket), at: new Date().toISOString(), exitCode: result.status ?? 1,
      stdout: result.stdout || "", stderr: result.stderr || result.error?.message || ""
    };
    // Publish a complete report exactly once. Concurrent retries must use the winner's evidence.
    if (!await saveJson(reportPath, report, true)) report = await existingReport();
    if (!report) throw new Error("A concurrent check report disappeared. Retry with a fresh run ID.");
  }
  return { ref, report };
}

async function syncSource(step, file, opts, workflow, snapshot) {
  const body = await fs.readFile(file, "utf8");
  const specId = "workflow-spec-" + hash(file).slice(0, 20);
  const existing = snapshot.specs?.find(spec => spec.id === specId);
  const parentId = existing?.parentId || opts.parent;
  if (!parentId) throw new Error("Provide --parent with the existing Feature or Issue ID for this Spec.");
  if (step === "spec") {
    const cache = path.join(runtime, specId + ".json");
    const baseline = await optionalFile(cache);
    const head = existing?.draft || existing?.revisions.at(-1);
    if (head && head.body !== body && (opts["base-hash"] ?? baseline?.hash) !== head.hash) {
      const committed = spawnSync("git", ["show", "HEAD:" + file], { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
      if (baseline || opts["base-hash"] || committed.status !== 0 || committed.stdout !== head.body) {
        throw new Error("The Spec changed since this file was synced. Compare the canvas draft and retry with --base-hash " + head.hash);
      }
    }
    snapshot = await workflow({
      action: "sync-spec", specId, parentId, title: markdownTitle(body), body, path: file,
      baseVersion: existing?.version ?? 0, baseDraftHash: existing?.draft?.hash ?? null, expectedRevision: snapshot.revision
    });
    const saved = snapshot.specs.find(spec => spec.id === specId);
    await saveJson(cache, { hash: (saved.draft || saved.revisions.at(-1)).hash });
  } else {
    if (!existing) throw new Error("Sync spec.md before importing its Tickets.");
    snapshot = await workflow({
      action: "sync-skill-tickets", specId, defaultIssueId: opts.issue,
      items: await parseIssues(file), expectedRevision: snapshot.revision
    });
  }
  const spec = snapshot.specs.find(item => item.id === specId);
  const tickets = snapshot.tickets.filter(item => item.specBinding?.specId === specId);
  console.log(JSON.stringify({
    specId, approved: spec.version, draftHash: spec.draft?.hash, revision: snapshot.revision,
    tickets: tickets.map(item => ({ id: item.id, title: item.title, status: item.status, path: item.specBinding.path }))
  }, null, 2));
}

async function run() {
  const split = process.argv.indexOf("--", 2);
  const args = process.argv.slice(2, split < 0 ? undefined : split);
  const command = split < 0 ? [] : process.argv.slice(split + 1);
  const { positionals: [step, input, attachment], values: opts } = parseArgs({
    args, allowPositionals: true,
    options: Object.fromEntries(["parent", "issue", "skill", "summary", "version", "base-hash", "run-id", "report", "focus"].map(key => [key, { type: "string" }]))
  });
  if (!["spec", "tickets", "start", "output", "check", "record-check", "status", "preview"].includes(step)) {
    throw new Error("Use spec, tickets, start, output, check, record-check, status or preview.");
  }
  const { workflow, daemon, session } = await connect();
  const snapshot = await workflow();
  if (step === "preview") {
    const url = new URL(daemon.origin);
    url.searchParams.set("sessionId", session.id);
    url.searchParams.set("token", daemon.token);
    if (opts.focus) url.searchParams.set("workflowTicket", opts.focus);
    const target = path.join(runtime, "preview.url");
    await fs.writeFile(target, url.href, { mode: 0o600 });
    console.log(target);
    return;
  }
  const file = await projectFile(input);
  if (step === "spec" || step === "tickets") return syncSource(step, file, opts, workflow, snapshot);

  const ticket = await resolveTicket(snapshot, file);
  if (step === "status") {
    console.log(JSON.stringify(ticket, null, 2));
    return;
  }
  const binding = ticket.specBinding;
  const specId = binding?.specId;
  const spec = binding && snapshot.specs?.find(item => item.id === specId);
  const skill = opts.skill || (step === "start" || step === "output" ? "poteto-mode" : "principle-prove-it-works");
  const workFile = path.join(runtime, ticket.id + ".json");
  const work = await optionalFile(workFile);
  const version = opts.version !== undefined ? Number(opts.version) : step === "start" ? binding?.version : work?.version;
  if (binding) {
    if (!Number.isSafeInteger(version)) throw new Error("Use start first or supply the exact --version from the handoff.");
    if (!spec?.version) throw new Error("workflow_spec_pending: The Spec awaits initial approval.");
    if (version !== binding.version || binding.version !== spec.version) {
      throw new Error("workflow_spec_stale: Review and acknowledge the latest approved Spec before continuing.");
    }
  } else if (version !== undefined) {
    throw new Error("This Ticket has no bound Spec. Omit --version for the original Ticket.");
  } else if (step !== "start" && ticket.skillRun?.path !== file) {
    throw new Error("Start the original Ticket from this file before recording Skill artifacts.");
  }
  let result;
  if (step === "start") {
    const runId = opts["run-id"] || "start-" + ticket.id + (binding ? "-v" + version : "");
    result = await workflow({
      action: "skill-start", ticketId: ticket.id, specVersion: version, skill, path: file, runId,
      summary: binding ? "按当前规格领取该 Ticket，进入实现。" : "按原 Ticket 的验收条件领取，进入实现。"
    });
    const claimed = result.tickets.find(item => item.id === ticket.id);
    if (claimed?.status !== "in_progress" || claimed.specBinding?.version !== version ||
        (binding && result.specs?.find(item => item.id === specId)?.version !== version)) {
      throw new Error("This Ticket and Spec are no longer active for this execution.");
    }
    await saveJson(workFile, { version, runId });
  } else if (step === "output") {
    const ref = await projectFile(attachment);
    const digest = hash(await fs.readFile(ref));
    result = await workflow({
      action: "skill-output", ticketId: ticket.id, specVersion: version, skill, path: ref, digest,
      summary: opts.summary || "实现产物 " + ref, runId: opts["run-id"] || "output-" + hash(ref + ":" + digest + ":" + version)
    });
  } else {
    let ref, report;
    if (step === "check") {
      ({ ref, report } = await runCheck(command, opts, ticket, version, skill, file));
    } else {
      ref = await projectFile(attachment || opts.report);
      report = validateReport(await optionalFile(ref), ticket, version);
    }
    const passed = report.exitCode === 0;
    const summary = opts.summary || `${passed ? "检查通过，等待人工验收" : "检查失败，返回实现"}（exit ${report.exitCode}）`;
    const basis = report.basis || {};
    result = await workflow({
      action: "skill-check", ticketId: ticket.id, specVersion: version, skill: report.skill, path: ref,
      summary, result: passed ? "passed" : "failed", runId: report.runId, digest: hash(await fs.readFile(ref)),
      baseReviewVersion: basis.baseReviewVersion, baseCheckId: basis.baseCheckId,
      baseStatus: basis.baseStatus, baseOutputId: basis.baseOutputId
    });
    if (!passed) process.exitCode = 1;
  }
  const saved = result.tickets.find(item => item.id === ticket.id);
  const approved = step === "start" && binding ? result.specs?.find(item => item.id === specId)?.revisions.find(item => item.version === version) : undefined;
  console.log(JSON.stringify({
    id: saved.id, status: saved.status, binding: saved.specBinding, check: saved.skillCheck, latest: saved.skillEvents?.at(-1),
    ...(step === "start" && { handoff: {
      ticket: { title: saved.title, description: saved.description, acceptance: saved.acceptance, dependsOn: saved.dependsOn },
      ...(approved && { approvedSpec: { title: approved.title, version: approved.version, hash: approved.hash, body: approved.body, path: approved.path } })
    } })
  }, null, 2));
}

try {
  await run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
