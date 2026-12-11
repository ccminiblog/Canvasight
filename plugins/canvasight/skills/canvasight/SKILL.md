---
name: canvasight
description: "Canvasight plugin index. Use for Canvasight or Scatter workflows including 打开画布 / 打开 Canvasight, image generation in the canvas, and splitting a feature into Issue and Ticket cards with a tree, board, and execution dependencies."
---

# Canvasight

Use this skill as the narrow index for Canvasight-specific work that does not clearly fit one specialized Canvasight skill.

## Project Feature Drafts

When the user asks to decompose a product feature into trackable Issues and Tickets, call `stage_canvasight_feature_draft` for the current project. Use the draft workflow for these cards and the graph writer for freeform diagrams.

- The Feature describes the user outcome. Each Issue gives an independently verifiable part of that outcome. Each Ticket has a stable draft key, one change, and concrete acceptance criteria.
- Add a Ticket's `dependsOn` keys only for work that must pass acceptance before that Ticket can start. Tickets with independent work can stay ready together. Use the same draft keys when describing the split to the user.
- Stage the result without starting work. Tell the user to open **Tree mode** from the canvas toolbar, refresh if it was already open, and review or edit the draft before confirming. Confirmed cards appear on the project tree. An actual implementation result can be submitted for review from the Ticket and needs a separate acceptance action before it unlocks work.

## Prefer Specialized Skills

- Use `canvasight-open` for opening the native widget through `open_canvasight`, verifying it through `await_canvasight_widget_ready`, recovering an explicit browser fallback, or claiming an existing browser canvas for the current Codex task.
- Use `canvasight-run` for Chat-only native widget bridge Run delivery, `claim_canvasight_thread`, `await_canvasight_run` fallback, and legacy Plan/Goal-to-Chat normalization.
- Use `canvasight-agent-team` when a Canvasight Run payload enables Agent Team or the user asks for role-registry or agent-report coordination.
- Use `canvasight-graph-writer` for creating or updating Canvasight nodes and edges from AI analysis, including active-canvas medium or complex requests that should be decomposed before direct execution.
- Use `canvasight-imagegen` when `@Canvasight` asks to generate, draw, or render a new bitmap directly into the active Page. It owns the verified-open, `$imagegen`, and atomic Asset import sequence.
- Use `canvasight-update` when the user asks to check for or install an official Canvasight update. Keep check-only requests read-only, and delegate installation and rollback entirely to its bundled updater.
- Use `canvasight-troubleshooting` for install, daemon, MCP cache, browser URL, or connection failures.

## Shared Boundaries

- Canvasight output must return through the MCP native widget host bridge or MCP daemon `await_canvasight_run` fallback, not app-server `turn/start`, UI automation, Accessibility, DOM clicks, or clipboard paste. Native widget host bridge includes MCP Apps `ui/message` and Codex/OpenAI compatibility `window.openai.sendFollowUpMessage`.
- Do not use macOS Accessibility automation, virtual clicks, clipboard paste, DOM clicks, or `codex://threads/new`.
- Page write behavior is controlled by `mode`; task structure is controlled by `graphType`.
- Normal plugin use should not ask the user to run `npm run dev`.
- `open_canvasight` completion is provisional. Treat its `sessionId` plus `openAttemptId` and the mandatory instance-bound await as one open action. Only verified fullscreen readiness with true React/project/canvas evidence confirms the native widget; fallback, daemon health, resource reads, and automated tests do not.
- An open Canvasight session creates active canvas context. Route explicit Feature, Issue, or Ticket decomposition to Project Feature Drafts. Other requests to write to the canvas use graph writing when they refer to the Canvasight graph.
- Prefer graph writing for later medium or complex structured requests, but keep small direct commands and Run payloads on their normal path.
