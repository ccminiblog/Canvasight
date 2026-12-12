import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";

const pluginRoot = path.join(import.meta.dirname, "..");
const entry = path.join(pluginRoot, "mcp", process.env.CANVASIGHT_WORKFLOW_TEST_SOURCE === "1" ? "server.source.mjs" : "server.mjs");

const card = (title) => ({ title, description: `Deliver ${title}.` });
const ticket = (key, title, dependsOn = []) => ({ ...card(title), key, acceptance: `Verify ${title}.`, dependsOn });
const feature = {
  ...card("Project creation"),
  issues: [
    { ...card("Server"), tickets: [ticket("A", "Project API")] },
    { ...card("Client"), tickets: [ticket("B", "Creation form"), ticket("C", "Integration", ["A", "B"])] }
  ]
};

async function harness() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "canvasight-workflow-"));
  const canvasightHome = path.join(root, "canvasight-home");
  const fakeCodex = path.join(root, "fake-codex.mjs");
  const projectPath = path.join(root, "project");
  const otherProjectPath = path.join(root, "other-project");
  await fsp.mkdir(projectPath);
  await fsp.mkdir(otherProjectPath);
  await fsp.writeFile(fakeCodex, `
import {createInterface} from 'node:readline';
createInterface({input: process.stdin}).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const response = {jsonrpc: '2.0', id: message.id, result: {model: 'workflow-test-model'}};
  if (message.params?.threadId === 'fail-preflight') {
    delete response.result;
    response.error = {code: -32000, message: 'Synthetic preflight rejection'};
  }
  console.log(JSON.stringify(response));
});
`);
  const env = {
    ...process.env,
    CODEX_THREAD_ID: "",
    CANVASIGHT_HOME: canvasightHome,
    CANVASIGHT_DAEMON_TOKEN: "isolated-workflow-test",
    CANVASIGHT_CODEX_NATIVE: "1",
    CANVASIGHT_CODEX_BIN: process.execPath,
    CANVASIGHT_CODEX_APP_SERVER_ARGS: fakeCodex,
    CANVASIGHT_CODEX_NATIVE_TIMEOUT_MS: "3000"
  };
  let daemon;
  let state;

  async function startDaemon() {
    daemon = spawn(process.execPath, [entry, "--daemon"], { cwd: pluginRoot, env, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    daemon.stderr.setEncoding("utf8");
    daemon.stderr.on("data", (value) => { stderr += value; });
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (daemon.exitCode !== null) break;
      try {
        const candidate = JSON.parse(await fsp.readFile(path.join(canvasightHome, "daemon.json"), "utf8"));
        if (candidate.pid === daemon.pid && (await fetch(`${candidate.origin}/api/health`)).ok) {
          state = candidate;
          return;
        }
      } catch {
        // The daemon publishes its address after startup.
      }
      await wait(35);
    }
    throw new Error(`Workflow test daemon did not start: ${stderr}`);
  }

  async function stopDaemon() {
    if (!daemon || daemon.exitCode !== null || daemon.signalCode !== null) return;
    const done = once(daemon, "exit");
    daemon.kill("SIGTERM");
    await done;
  }

  async function request(route, body, expectedStatus = 200, headers = {}) {
    const response = await fetch(`${state.origin}${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "x-canvasight-token": state.token, "content-type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data = await response.json();
    if (expectedStatus !== null) assert.equal(response.status, expectedStatus, JSON.stringify(data));
    return expectedStatus === null ? { status: response.status, data } : data;
  }

  async function openSession(threadId = "workflow-test-thread", targetDisplayMode) {
    const opened = await request("/api/sessions", { projectPath, threadId, targetDisplayMode, language: "en" });
    const rootRoute = `/api/sessions/${opened.session.sessionId}`;
    return { ...opened, rootRoute, run: `${rootRoute}/run`, workflow: `${rootRoute}/workflow` };
  }

  async function stageThroughMcp(draft) {
    const payload = [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "workflow-smoke", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "stage_canvasight_feature_draft", arguments: { projectPath, feature: draft } } }
    ];
    return new Promise((resolve, reject) => {
      const child = execFile(process.execPath, [entry], { cwd: pluginRoot, env, timeout: 7000 }, (error, stdout) => {
        if (error) return reject(error);
        try {
          const messages = stdout.trim().split("\n").map(JSON.parse);
          assert.equal(messages.find(({ id }) => id === 2).result.tools.some(({ name }) => name === "stage_canvasight_feature_draft"), true);
          const result = messages.find(({ id }) => id === 3).result;
          assert.equal(result.isError, undefined, JSON.stringify(result));
          resolve(result.structuredContent.draft);
        } catch (failure) {
          reject(failure);
        }
      });
      child.stdin.end(`${payload.map((message) => JSON.stringify(message)).join("\n")}\n`);
    });
  }

  return { root, projectPath, otherProjectPath, request, openSession, stageThroughMcp, startDaemon, stopDaemon };
}

async function readyWidget(h, session) {
  const identity = {
    openAttemptId: session.session.openAttempt.openAttemptId,
    widgetInstanceId: "workflow-test-fullscreen",
    threadId: session.session.codexThreadId,
    displayMode: "fullscreen",
    reactMounted: true
  };
  const headers = {
    "x-canvasight-open-attempt-id": identity.openAttemptId,
    "x-canvasight-widget-instance-id": identity.widgetInstanceId,
    "x-canvasight-thread-id": identity.threadId,
    "x-canvasight-display-mode": identity.displayMode,
    "x-canvasight-react-mounted": "true"
  };
  const result = await h.request(`${session.rootRoute}/widget-ready`, {
    ...identity,
    status: "ready",
    projectHydrated: true,
    canvasRendered: true,
    canvasVisible: true,
    canvasWidth: 1200,
    canvasHeight: 800
  }, 200, headers);
  assert.equal(result.verified, true);
  return headers;
}

test("feature review, project isolation, and guarded serial/parallel Ticket starts", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const first = await h.openSession();
    const second = await h.openSession("workflow-second-thread");
    const original = await h.request(first.workflow);
    assert.deepEqual(original, { features: [], issues: [], tickets: [], notes: [], assets: [], groups: [], revision: 0 });
    const originalGraph = first.document;

    const staged = await h.stageThroughMcp(feature);
    assert.deepEqual((await h.request(first.workflow)).draft, staged);
    assert.equal((await h.request(first.workflow)).features.length, 0);
    assert.deepEqual(await h.stageThroughMcp(feature), staged);
    await h.request(first.workflow, { action: "discard", requestId: staged.requestId });
    assert.equal((await h.request(first.workflow, { action: "commit", ...staged }, 409)).code, "workflow_draft_changed");
    assert.equal((await h.request(first.workflow)).features.length, 0);

    const drafts = [
      ["invalid-reference", [ticket("X", "Unknown", ["missing"]) ]],
      ["self-reference", [ticket("X", "Self", ["X"]) ]],
      ["cyclic", [ticket("X", "First", ["Y"]), ticket("Y", "Second", ["X"]) ]],
      ["duplicate", [ticket("X", "First"), ticket("X", "Second") ]]
    ];
    for (const [requestId, tickets] of drafts) {
      const before = await h.request(first.workflow);
      assert.equal((await h.request(first.workflow, { action: "commit", requestId, feature: { ...card(requestId), issues: [{ ...card("Malformed"), tickets }] } }, 400)).code, "invalid_workflow_input");
      assert.deepEqual(await h.request(first.workflow), before);
    }

    const review = await h.stageThroughMcp(feature);
    const commit = { action: "commit", requestId: review.requestId, feature: { ...review.feature, title: "Reviewed project creation" } };
    assert.equal((await h.request(first.workflow, { ...commit, projectPath: h.otherProjectPath }, 409)).code, "workflow_project_changed");
    const created = await h.request(first.workflow, commit);
    assert.equal(created.features.length, 1);
    assert.equal(created.issues.length, 2);
    assert.equal(created.tickets.length, 3);
    assert.equal(created.draft, undefined);
    assert.equal(created.features[0].title, "Reviewed project creation");
    assert.deepEqual(await h.request(second.workflow, commit), created);
    assert.equal((await h.request(first.workflow, { ...commit, feature }, 409)).code, "workflow_request_reused");
    const [a, b, c] = created.tickets;
    assert.deepEqual(c.dependsOn, [a.id, b.id]);
    const start = (workflowTicketId, extra = {}) => ({ workflowTicketId, projectPath: h.projectPath, ...extra });
    const blocked = await h.request(first.run, start(c.id), 409);
    assert.equal(blocked.code, "workflow_ticket_blocked");
    assert.deepEqual(blocked.details.blockers.map(({ id }) => id), [a.id, b.id]);
    assert.deepEqual(await h.request(first.workflow), created);
    assert.equal((await h.request(first.run, { nodeIds: [c.id], markdown: "Override" }, 400)).code, "invalid_workflow_input");
    assert.equal((await h.request(first.run, start(a.id, { projectPath: h.otherProjectPath }), 409)).code, "workflow_project_changed");
    const unclaimed = await h.openSession(null);
    assert.equal((await h.request(unclaimed.run, start(a.id), 409)).code, "workflow_thread_required");

    const brokenWidget = await h.openSession("fail-preflight", "fullscreen");
    const brokenIdentity = await readyWidget(h, brokenWidget);
    await h.request(brokenWidget.run, start(a.id, { deliveryMode: "widget_bridge_prepare" }), 502, brokenIdentity);
    assert.equal((await h.request(first.workflow)).tickets[0].status, "todo");
    const native = await h.openSession("native-workflow-test", "fullscreen");
    const nativeIdentity = await readyWidget(h, native);
    const prepared = await h.request(native.run, start(a.id, { deliveryMode: "widget_bridge_prepare", markdown: "Malicious caller replacement" }), 200, nativeIdentity);
    assert.equal(prepared.status, "prepared");
    assert.equal(prepared.codexNative.status, "applied_chat");
    assert.match(prepared.markdown, /Verify Project API/);
    assert.doesNotMatch(prepared.markdown, /Malicious caller replacement|Integration/);
    assert.equal(prepared.workflow.tickets[0].status, "in_progress");

    const parallel = await Promise.all([h.request(first.run, start(b.id), null), h.request(second.run, start(b.id), null)]);
    assert.deepEqual(parallel.map(({ status }) => status).sort(), [200, 409]);
    assert.equal((await h.request(first.workflow)).tickets.filter(({ status }) => status === "in_progress").length, 2);
    const queued = await h.request("/api/runs/await", { projectPath: h.projectPath, timeoutMs: 30 });
    assert.deepEqual(queued.nodeIds, [b.id]);
    assert.match(queued.markdown, /Verify Creation form/);
    assert.equal((await h.request("/api/runs/await", { projectPath: h.projectPath, timeoutMs: 30 })).status, "timeout");

    const action = (kind, ticketId, fields = {}) => h.request(first.workflow, { action: kind, ticketId, ...fields });
    await h.request(first.workflow, { action: "submit", ticketId: a.id, evidence: " " }, 400);
    const aReview = await action("submit", a.id, { evidence: "API tests passed" });
    await action("accept", a.id, { reviewVersion: aReview.tickets[0].reviewVersion });
    const review1 = await action("submit", b.id, { evidence: "Form evidence 1" });
    await action("return", b.id, { reviewVersion: review1.tickets[1].reviewVersion });
    const review2 = await action("submit", b.id, { evidence: "Form evidence 2" });
    assert.equal((await h.request(first.workflow, { action: "accept", ticketId: b.id, reviewVersion: review1.tickets[1].reviewVersion }, 409)).code, "workflow_review_changed");
    assert.deepEqual((await h.request(first.run, start(c.id), 409)).details.blockers.map(({ id }) => id), [b.id]);
    await action("accept", b.id, { reviewVersion: review2.tickets[1].reviewVersion, evidence: "Overwrite" });
    const final = await h.request(first.run, start(c.id));
    assert.equal(final.workflow.tickets[1].evidence, "Form evidence 2");
    assert.equal(final.workflow.tickets[2].status, "in_progress");

    await h.stopDaemon();
    await h.startDaemon();
    const reopened = await h.openSession();
    assert.deepEqual(reopened.document, originalGraph);
    assert.deepEqual(await h.request(reopened.workflow), final.workflow);
    assert.deepEqual(await h.request(reopened.workflow, commit), final.workflow);
    assert.equal((await h.request(reopened.run, start(c.id), 409)).code, "workflow_ticket_state_conflict");
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("create workflow tree cards from their parents and retain the Ticket launch gate", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const session = await h.openSession();
    const otherTab = await h.openSession("workflow-other-tab");
    const staged = await h.stageThroughMcp(feature);
    const add = (requestId, kind, fields = {}) => ({ action: "add-card", requestId, kind, ...card(requestId), ...fields });

    const addFeature = add("manual-feature", "feature");
    const withFeature = await h.request(session.workflow, addFeature);
    assert.equal(withFeature.features.length, 1);
    assert.deepEqual(withFeature.issues, []);
    assert.deepEqual(withFeature.draft, staged);
    assert.deepEqual(await h.request(otherTab.workflow, addFeature), withFeature);
    assert.equal((await h.request(session.workflow, { ...addFeature, title: "Changed" }, 409)).code, "workflow_request_reused");
    assert.equal((await h.request(session.workflow, { action: "commit", requestId: addFeature.requestId, feature }, 409)).code, "workflow_request_reused");
    assert.deepEqual(await h.request(session.workflow), withFeature);

    const featureId = withFeature.features[0].id;
    const addIssue = add("manual-issue", "issue", { parentId: featureId });
    const withIssue = await h.request(session.workflow, addIssue);
    const issue = withIssue.issues[0];
    assert.equal(issue.featureId, featureId);
    assert.equal(withIssue.tickets.length, 0);

    const otherProject = await h.request("/api/sessions", { projectPath: h.otherProjectPath, threadId: "workflow-other-project" });
    const otherWorkflow = `/api/sessions/${otherProject.session.sessionId}/workflow`;
    const beforeOtherProject = await h.request(otherWorkflow);
    await h.request(otherWorkflow, addIssue, 400);
    assert.deepEqual(await h.request(otherWorkflow), beforeOtherProject);

    const addPrerequisite = add("manual-prerequisite", "ticket", { parentId: issue.id, acceptance: "Verify the API." });
    const [withTicket, replay] = await Promise.all([
      h.request(session.workflow, addPrerequisite),
      h.request(otherTab.workflow, addPrerequisite)
    ]);
    assert.deepEqual(withTicket, replay);
    assert.equal(withTicket.tickets.length, 1);
    const prerequisite = withTicket.tickets[0];
    assert.equal(prerequisite.issueId, issue.id);
    assert.equal(prerequisite.status, "todo");

    const invalid = [
      add("feature-with-parent", "feature", { parentId: featureId }),
      add("issue-under-issue", "issue", { parentId: issue.id }),
      add("ticket-under-feature", "ticket", { parentId: featureId, acceptance: "Verify." }),
      add("empty-title", "ticket", { parentId: issue.id, title: " ", acceptance: "Verify." }),
      add("empty-acceptance", "ticket", { parentId: issue.id, acceptance: " " }),
      add("unknown-prerequisite", "ticket", { parentId: issue.id, acceptance: "Verify.", dependsOn: ["missing"] }),
      add("duplicate-prerequisite", "ticket", { parentId: issue.id, acceptance: "Verify.", dependsOn: [prerequisite.id, prerequisite.id] })
    ];
    for (const input of invalid) {
      assert.equal((await h.request(session.workflow, input, 400)).code, "invalid_workflow_input");
    }
    assert.deepEqual(await h.request(session.workflow), withTicket);

    const addDependent = add("manual-dependent", "ticket", { parentId: issue.id, acceptance: "Verify the UI.", dependsOn: [prerequisite.id] });
    const dependent = (await h.request(session.workflow, addDependent)).tickets[1];
    const blocked = await h.request(session.run, { workflowTicketId: dependent.id }, 409);
    assert.equal(blocked.code, "workflow_ticket_blocked");
    assert.deepEqual(blocked.details.blockers.map(({ id }) => id), [prerequisite.id]);
    await h.request(session.run, { workflowTicketId: prerequisite.id });
    const review = await h.request(session.workflow, { action: "submit", ticketId: prerequisite.id, evidence: "API tests passed." });
    assert.equal((await h.request(session.run, { workflowTicketId: dependent.id }, 409)).code, "workflow_ticket_blocked");
    await h.request(session.workflow, { action: "accept", ticketId: prerequisite.id, reviewVersion: review.tickets[0].reviewVersion });
    const final = (await h.request(session.run, { workflowTicketId: dependent.id })).workflow;
    assert.equal(final.tickets[1].status, "in_progress");
    assert.deepEqual(final.draft, staged);

    await h.stopDaemon();
    await h.startDaemon();
    const reopened = await h.openSession();
    assert.deepEqual(await h.request(reopened.workflow, addDependent), final);
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("edit workflow card text in place without losing sibling edits or Ticket state", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const first = await h.openSession();
    const second = await h.openSession("workflow-other-editor");
    const created = await h.request(first.workflow, { action: "commit", requestId: "editable-cards", feature });
    const [featureCard] = created.features;
    const [issueCard] = created.issues;
    const [prerequisite, form, integration] = created.tickets;
    const edit = (kind, cardId, base, changes) => ({ action: "edit-card", kind, cardId, base, changes });

    const renameFeature = edit("feature", featureCard.id, { title: featureCard.title }, { title: "  项目创建流程  " });
    const renamed = await h.request(first.workflow, renameFeature);
    assert.equal(renamed.features[0].title, "项目创建流程");
    assert.deepEqual(await h.request(second.workflow, renameFeature), renamed);

    const markup = "# 接口\n\n**验收**和 `ID`\n\n- 启动成功\n";
    await Promise.all([
      h.request(first.workflow, edit("issue", issueCard.id, { title: issueCard.title }, { title: "接口与服务" })),
      h.request(second.workflow, edit("issue", issueCard.id, { description: issueCard.description }, { description: markup }))
    ]);
    const concurrent = await h.request(first.workflow);
    assert.deepEqual(concurrent.issues[0], { ...issueCard, title: "接口与服务", description: markup });

    const staleEdit = edit("issue", issueCard.id, { title: issueCard.title, description: markup }, {
      title: "过期标题", description: "此字段也不能改"
    });
    const stale = await h.request(second.workflow, staleEdit, 409);
    assert.equal(stale.code, "workflow_card_changed");
    assert.deepEqual(stale.details.fields, ["title"]);
    assert.deepEqual(await h.request(first.workflow), concurrent);

    const invalid = [
      edit("issue", issueCard.id, { title: "接口与服务" }, { title: " " }),
      edit("issue", issueCard.id, { description: markup }, { description: 42 }),
      edit("issue", issueCard.id, {}, { description: "" }),
      edit("ticket", integration.id, { status: "todo" }, { status: "accepted" }),
      edit("ticket", integration.id, { dependsOn: integration.dependsOn }, { dependsOn: "not-an-array" }),
      edit("feature", featureCard.id, {}, {})
    ];
    for (const input of invalid) {
      assert.equal((await h.request(first.workflow, input, 400)).code, "invalid_workflow_input");
    }
    assert.equal((await h.request(first.workflow, edit("ticket", issueCard.id, { description: markup }, { description: "" }), 404)).code, "workflow_card_not_found");
    const otherProject = await h.request("/api/sessions", { projectPath: h.otherProjectPath, threadId: "workflow-foreign-editor" });
    const foreignRoute = `/api/sessions/${otherProject.session.sessionId}/workflow`;
    assert.equal((await h.request(foreignRoute, renameFeature, 404)).code, "workflow_card_not_found");
    assert.deepEqual(await h.request(first.workflow), concurrent);

    const cleared = await h.request(first.workflow, edit("issue", issueCard.id, { description: markup }, { description: "" }));
    assert.equal(cleared.issues[0].description, "");
    await h.request(first.run, { workflowTicketId: prerequisite.id });
    const submitted = await h.request(first.workflow, { action: "submit", ticketId: prerequisite.id, evidence: "API tests passed" });
    const editedPrerequisite = await h.request(second.workflow, edit("ticket", prerequisite.id, {
      title: prerequisite.title, description: prerequisite.description
    }, { title: "已测试的项目接口", description: markup }));
    assert.deepEqual(editedPrerequisite.tickets[0], { ...submitted.tickets[0], title: "已测试的项目接口", description: markup });
    assert.deepEqual(editedPrerequisite.tickets[2], integration);
    assert.deepEqual((await h.request(first.run, { workflowTicketId: integration.id }, 409)).details.blockers, [
      { id: prerequisite.id, title: "已测试的项目接口" }, { id: form.id, title: form.title }
    ]);

    await h.stopDaemon();
    await h.startDaemon();
    const reopened = await h.openSession();
    assert.deepEqual(await h.request(reopened.workflow), editedPrerequisite);
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("persist project root text as a workflow override", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const first = await h.openSession();
    const second = await h.openSession("workflow-second-root-editor");
    const created = await h.request(first.workflow, { action: "commit", requestId: "editable-root", feature });
    assert.equal(created.project, undefined);
    const rootEdit = (base, changes) => ({ action: "edit-card", kind: "project", cardId: "workflow-project-root", base, changes });
    const invalidId = { ...rootEdit({ title: "project" }, { title: "重命名" }), cardId: created.features[0].id };
    assert.equal((await h.request(first.workflow, invalidId, 404)).code, "workflow_card_not_found");
    assert.equal((await h.request(first.workflow, rootEdit({ description: "stale" }, { description: "Root text" }), 409)).code, "workflow_card_changed");

    const rename = rootEdit({ title: "project" }, { title: "  项目展板  " });
    const renamed = await h.request(first.workflow, rename);
    assert.deepEqual(renamed.project, { title: "项目展板" });
    assert.deepEqual(await h.request(second.workflow, rename), renamed);
    assert.equal((await h.request(second.workflow, rootEdit({ title: "project" }, { title: "过期名称" }), 409)).code, "workflow_card_changed");

    const body = "## 团队目标\n\n- 先验收，再启动\n";
    const edited = await h.request(second.workflow, rootEdit({ description: "" }, { description: body }));
    assert.deepEqual(edited.project, { title: "项目展板", description: body });
    assert.deepEqual(edited.features, created.features);
    assert.deepEqual(edited.issues, created.issues);
    assert.deepEqual(edited.tickets, created.tickets);

    await h.stopDaemon();
    await h.startDaemon();
    const reopened = await h.openSession();
    assert.deepEqual(await h.request(reopened.workflow), edited);
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("attach editable Notes to workflow cards without adding executable Tickets", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const first = await h.openSession();
    const created = await h.request(first.workflow, { action: "commit", requestId: "annotated-workflow", feature });
    const parentIds = ["workflow-project-root", created.features[0].id, created.issues[0].id, created.tickets[2].id];
    const addNote = (parentId) => ({
      action: "add-card", kind: "note", requestId: `note-for-${parentId}`, parentId, ...card("审核备注")
    });
    for (const parentId of parentIds) await h.request(first.workflow, addNote(parentId));
    const combined = await h.request(first.workflow);
    assert.deepEqual(combined.notes.map(({ parentId }) => parentId), parentIds);
    assert.ok(combined.notes.every(({ id }) => id.startsWith("workflow-note-")));
    assert.deepEqual(combined.tickets, created.tickets);
    assert.deepEqual(await h.request(first.workflow, addNote(parentIds[2])), combined);
    const [note] = combined.notes;
    const invalidNotes = [
      addNote("missing"),
      addNote(note.id),
      { ...addNote(parentIds[0]), acceptance: "Cannot accept a note" }
    ];
    for (const invalid of invalidNotes) {
      assert.equal((await h.request(first.workflow, invalid, 400)).code, "invalid_workflow_input");
    }
    assert.equal((await h.request(first.workflow, {
      action: "add-card", kind: "ticket", requestId: "reject-note-dependency", parentId: created.issues[0].id,
      ...card("Blocked by note"), acceptance: "Verify", dependsOn: [note.id]
    }, 400)).code, "invalid_workflow_input");

    const edit = {
      action: "edit-card", kind: "note", cardId: note.id, base: { description: note.description },
      changes: { description: "**需要复查**\n" }
    };
    const updated = await h.request(first.workflow, edit);
    assert.deepEqual(updated.notes[0], { ...note, description: "**需要复查**\n" });
    assert.deepEqual(updated.tickets, created.tickets);
    assert.deepEqual(await h.request(first.workflow, edit), updated);
    assert.equal((await h.request(first.workflow, { ...edit, changes: { description: "过期正文" } }, 409)).code, "workflow_card_changed");
    assert.deepEqual(await h.request(first.workflow), updated);
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("create inline cards and undo or redo their creation without losing edits or identity", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const first = await h.openSession();
    const other = await h.openSession("workflow-inline-replay");
    const add = (kind, requestId, parentId) => ({ action: "add-card", kind, requestId, title: "新节点", parentId, inline: true });
    const history = (action, kind, cardId) => ({ action, kind, cardId });
    const firstRequest = add("feature", "inline-feature");
    const [firstResult, replay] = await Promise.all([
      h.request(first.workflow, firstRequest), h.request(other.workflow, firstRequest)
    ]);
    assert.deepEqual(firstResult, replay);
    const [featureCard] = firstResult.features;
    assert.equal(featureCard.description, "");
    const [issue] = (await h.request(first.workflow, add("issue", "inline-issue", featureCard.id))).issues;
    const ticketRequest = add("ticket", "inline-ticket", issue.id);
    const [createdTicket] = (await h.request(first.workflow, ticketRequest)).tickets;
    assert.deepEqual([createdTicket.description, createdTicket.acceptance], ["", ""]);
    const edited = (await h.request(first.workflow, {
      action: "edit-card", kind: "ticket", cardId: createdTicket.id,
      base: { title: createdTicket.title, description: "" }, changes: { title: "Editable child", description: "**Preserve this edit.**\n" }
    })).tickets[0];

    const undoFeature = history("undo-add-card", "feature", featureCard.id);
    assert.equal((await h.request(first.workflow, undoFeature, 409)).code, "workflow_card_undo_conflict");
    const undoTicket = history("undo-add-card", "ticket", createdTicket.id);
    const withoutTicket = await h.request(first.workflow, undoTicket);
    assert.deepEqual(withoutTicket.tickets, []);
    assert.deepEqual(await h.request(other.workflow, undoTicket), withoutTicket);
    assert.deepEqual(await h.request(other.workflow, ticketRequest), withoutTicket);

    await h.stopDaemon();
    await h.startDaemon();
    const reopened = await h.openSession();
    const undoIssue = history("undo-add-card", "issue", issue.id);
    const redoTicket = history("redo-add-card", "ticket", createdTicket.id);
    await h.request(reopened.workflow, undoIssue);
    assert.equal((await h.request(reopened.workflow, redoTicket, 409)).code, "workflow_card_redo_conflict");
    await h.request(reopened.workflow, history("redo-add-card", "issue", issue.id));
    const redone = await h.request(reopened.workflow, redoTicket);
    assert.deepEqual(redone.tickets, [edited]);
    assert.deepEqual(await h.request(reopened.workflow, redoTicket), redone);
    assert.equal((await h.request(reopened.workflow, history("undo-add-card", "issue", createdTicket.id), 404)).code, "workflow_card_not_found");
    assert.deepEqual(await h.request(reopened.workflow), redone);
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("configure inline Ticket acceptance and prerequisites without weakening the launch gate", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const first = await h.openSession();
    const tree = await h.request(first.workflow, { action: "commit", requestId: "for-inline-dependencies", feature });
    const [prerequisite, , integration] = tree.tickets;
    const inline = (await h.request(first.workflow, {
      action: "add-card", kind: "ticket", title: "验证交付", requestId: "configure-inline", parentId: tree.issues[1].id, inline: true
    })).tickets.at(-1);
    assert.equal((await h.request(first.run, { workflowTicketId: inline.id }, 409)).code, "workflow_acceptance_required");
    const edit = (cardId, base, changes) => ({ action: "edit-card", cardId, kind: "ticket", base, changes });
    const configure = edit(inline.id, { acceptance: "", dependsOn: [] }, { acceptance: "The API is verified.", dependsOn: [prerequisite.id] });
    const configured = await h.request(first.workflow, configure);
    assert.deepEqual(await h.request(first.workflow, configure), configured);
    assert.equal((await h.request(first.run, { workflowTicketId: inline.id }, 409)).code, "workflow_ticket_blocked");
    const external = await h.request("/api/sessions", { projectPath: h.otherProjectPath });
    const externalRoute = `/api/sessions/${external.session.sessionId}/workflow`;
    const externalTree = await h.request(externalRoute, { action: "commit", requestId: "foreign-prerequisite", feature });
    for (const dependsOn of [[inline.id], ["missing-ticket"], [externalTree.tickets[0].id]]) {
      await h.request(first.workflow, edit(inline.id, { dependsOn: [prerequisite.id] }, { dependsOn }), 400);
    }
    await h.request(first.workflow, edit(prerequisite.id, { dependsOn: [] }, { dependsOn: [inline.id] }), 400);
    await h.request(first.workflow, edit(prerequisite.id, { dependsOn: [] }, { dependsOn: [integration.id] }), 400);
    assert.equal((await h.request(first.workflow, edit(inline.id, { dependsOn: [] }, { dependsOn: [integration.id] }), 409)).code, "workflow_card_changed");
    assert.deepEqual(await h.request(first.workflow), configured);

    await h.request(first.run, { workflowTicketId: prerequisite.id });
    const review = await h.request(first.workflow, { action: "submit", ticketId: prerequisite.id, evidence: "API verified" });
    await h.request(first.workflow, { action: "accept", ticketId: prerequisite.id, reviewVersion: review.tickets[0].reviewVersion });
    const started = await h.request(first.run, { workflowTicketId: inline.id });
    assert.equal(started.workflow.tickets.at(-1).status, "in_progress");
    assert.equal((await h.request(first.workflow, edit(inline.id, { acceptance: "The API is verified." }, { acceptance: "" }), 409)).code, "workflow_ticket_state_conflict");
    assert.equal((await h.request(first.workflow, edit(inline.id, { dependsOn: [prerequisite.id] }, { dependsOn: [] }), 409)).code, "workflow_ticket_state_conflict");
    assert.equal((await h.request(first.workflow, { action: "undo-add-card", kind: "ticket", cardId: inline.id }, 409)).code, "workflow_card_undo_conflict");
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});

test("workflow assets and groups preserve files, memberships, and ticket prerequisites", { timeout: 30_000 }, async () => {
  const h = await harness();
  try {
    await h.startDaemon();
    const session = await h.openSession();
    const commit = await h.request(session.workflow, { action: "commit", requestId: "asset-group-feature", feature });
    const [a, b, c] = commit.tickets;
    const [file, media] = await h.request(`${session.rootRoute}/attachments`, { files: [
      { name: "验收说明.txt", mime: "text/plain", source: "upload", dataBase64: Buffer.from("verification note").toString("base64") },
      { name: "diagram.svg", mime: "application/octet-stream", source: "upload", dataBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString("base64") }
    ] });

    await h.request(session.workflow, { action: "add-assets", requestId: "invalid-parent", parentId: "missing-parent", attachments: [file] }, 400);
    const other = await h.request("/api/sessions", { projectPath: h.otherProjectPath, threadId: "asset-group-other-project" });
    await h.request(`/api/sessions/${other.session.sessionId}/workflow`, { action: "add-assets", requestId: "foreign-asset", attachments: [file] }, 400);
    const add = { action: "add-assets", requestId: "upload-assets", parentId: a.id, attachments: [file, media] };
    const added = await h.request(session.workflow, add);
    assert.deepEqual(await h.request(session.workflow, add), added);
    const [fileCard, mediaCard] = added.assets;
    assert.equal(fileCard.attachment.kind, "file");
    assert.equal(mediaCard.attachment.kind, "image");
    assert.equal(mediaCard.attachment.mime, "image/svg+xml");
    assert.equal(mediaCard.parentId, a.id);
    assert.equal(fileCard.attachment.originalName, "验收说明.txt");
    assert.match(fileCard.attachment.fileUrl, /^\/api\/asset\?/);

    const group = { action: "group-cards", requestId: "make-group", title: "Acceptance files", memberIds: [a.id, fileCard.id, mediaCard.id] };
    assert.equal((await h.request(session.workflow, { ...group, expectedRevision: commit.revision }, 409)).code, "workflow_revision_changed");
    const first = await h.request(session.workflow, { ...group, expectedRevision: added.revision });
    assert.deepEqual(await h.request(session.workflow, group), first);
    const firstGroup = first.groups[0];
    await h.request(session.workflow, { ...group, requestId: "invalid-group", memberIds: ["workflow-project-root", a.id] }, 400);
    await h.request(session.workflow, { action: "set-groups", base: first.groups, groups: [firstGroup, { ...firstGroup, id: "workflow-group-duplicate", memberIds: [a.id, b.id] }] }, 409);
    const regrouped = await h.request(session.workflow, { ...group, requestId: "regroup-cards", memberIds: [a.id, fileCard.id] });
    assert.equal(regrouped.groups.length, 1);
    assert.notEqual(regrouped.groups[0].id, firstGroup.id);
    assert.deepEqual(regrouped.groups[0].memberIds, [a.id, fileCard.id]);
    const ungrouped = await h.request(session.workflow, { action: "ungroup-cards", ids: [fileCard.id] });
    assert.deepEqual(ungrouped.groups, []);
    const restored = await h.request(session.workflow, { action: "set-groups", base: [], groups: regrouped.groups });
    assert.deepEqual(restored.groups, regrouped.groups);
    await h.request(session.workflow, { action: "set-groups", base: [], groups: first.groups }, 409);
    assert.equal((await h.request(session.run, { workflowTicketId: c.id }, 409)).code, "workflow_ticket_blocked");

    const removed = await h.request(session.workflow, { action: "remove-asset", assetId: fileCard.id });
    assert.deepEqual(removed.groups, []);
    assert.deepEqual(removed.assets.map(asset => asset.id), [mediaCard.id]);
    assert.equal(await fsp.readFile(file.storedPath, "utf8"), "verification note");
    const undone = await h.request(session.workflow, { action: "set-assets", base: removed.assets, assets: restored.assets, baseGroups: removed.groups, groups: restored.groups });
    assert.deepEqual(undone.assets, restored.assets);
    assert.deepEqual(undone.groups, restored.groups);
    await h.request(session.workflow, { action: "set-assets", base: removed.assets, assets: [], baseGroups: removed.groups, groups: [] }, 409);
    await h.request(session.workflow, { action: "set-assets", base: undone.assets, assets: removed.assets }, 409);

    const persisted = JSON.parse(await fsp.readFile(path.join(h.projectPath, ".scatter", "workflow.json"), "utf8"));
    assert.equal(persisted.assets[0].attachment.fileUrl, "");
    await h.stopDaemon();
    await h.startDaemon();
    const reopened = await h.openSession("asset-group-reopened-thread");
    assert.deepEqual(reopened.document, session.document);
    assert.deepEqual(await h.request(reopened.workflow), undone);
    assert.deepEqual(undone.tickets, commit.tickets);
  } finally {
    await h.stopDaemon();
    await fsp.rm(h.root, { recursive: true, force: true });
  }
});
