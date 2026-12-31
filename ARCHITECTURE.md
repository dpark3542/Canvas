# Architecture

Canvas is a local browser UI over the Codex app-server JSON-RPC protocol. It is not an agent runtime: Codex remains responsible for authentication, models, conversation persistence, tools, sandboxing, approvals, and execution.

## Codex integration

`server/codex.ts` starts one long-lived `codex app-server --stdio` transport and performs JSON-RPC initialization with the required capabilities. It correlates requests, forwards notifications, and pins the native Auto Review reviewer at thread and turn boundaries. Canvas never forwards approval requests or grants permissions itself; unsupported client callbacks fail closed.

`server/agent.ts` maps Codex threads, turns, items, deltas, tool lifecycle notifications, interruption, forks, model settings, reasoning effort, and native follow-ups into Canvas's transport-neutral reducer events. A busy thread can remain in the same app-server while Canvas changes views; it is tracked as a background run until the turn completes.

With paginated Codex app-server, Canvas warms a bounded page per eligible chat using `thread/turns/list`. Existing chats use `thread/resume` with `excludeTurns: true` and reuse a fresh warm page when available. The browser receives at most one normal 40-message/256 KiB page at a time and requests older pages when needed to fill the visible pane or when the reader scrolls up. Older app-server versions without paged reads fall back to full resume; Codex always owns the model's native history.

## Conversation and metadata ownership

Codex owns conversations and native storage. Canvas uses opaque Codex thread IDs as sidebar/session keys; it does not inspect or modify Codex rollout files. Rewriting a user message forks the thread before that turn, names the branch, and sends the replacement, leaving the source thread unchanged.

Canvas-owned metadata remains `.canvas/ui.json`: folders, folder assignments, drafts, UI preferences, and unread completion receipts. A message edit atomically swaps the native thread behind a stable Canvas chat key. Superseded threads are preserved and filtered from Canvas discovery; a failed edit leaves the current version in place. Image inputs are written privately under `.canvas/attachments` and passed to Codex as local-image inputs so Canvas-created images survive reopening and branch rewrites.

Root and folder prompts are native `developerInstructions` configuration, not injected conversation items. A server-only file keyed by the stable Canvas chat ID stores the exact effective bundle for native start, resume, and fork. Native context construction owns reapplication during compaction; browser metadata and background workers do not carry these snapshots. The root precedes the folder chain after any existing native configured developer instructions.

An isolated ephemeral Codex worker optionally copyedits Notes. Notes live in browser storage and are not included in Canvas metadata or the native conversation; only explicitly opted-in note text is sent for copyediting. Canvas does not infer or inject persistent context from user messages.

## Browser transport

The loopback HTTP server uses a launch-token-to-HttpOnly-cookie handshake and same-origin mutation checks. A single SSE stream sends snapshots, state, transcript events, sessions, metadata, usage, notices, and running-thread updates. The browser reducer in `shared.ts` stays transport-neutral so live Codex notifications and hydrated history render identically.

## Activity presentation

`src/turns.ts` projects both live and historical messages into renderable entries. Empty text and reasoning are not boundaries. Consecutive work is a single entry. A busy transcript has exactly one Working row: either the trailing work group or a footer, including while prose streams. Retry and compaction status belong to that row rather than creating their own Working headers. Use `ActivityStack` for standalone status rows, work rows, and nested disclosures so they share the same row spacing. Each work list uses only its own item timings; it never inherits elapsed time from the native turn.

## Tools and safety

Codex built-in command, file-change, MCP, dynamic-tool, web-search, image-view, and collaboration items are projected into Canvas activity blocks. Canvas does not reinterpret commands or translate shells. Codex’s native Auto Review handles permission decisions, and Codex remains authoritative for sandbox enforcement.

## Usage

`server/usage.ts` reads best-effort rate-limit data through `account/rateLimits/read` on the existing authenticated app-server connection. It publishes only sanitized display text and never handles a browser-visible credential.

## Dependencies

Dependencies are intentionally narrow: native Node APIs, React/React DOM, Streamdown code/math/Mermaid, KaTeX, Vite, TypeScript, and project-local Playwright. No database, state library, component framework, or copied Codex runtime is shipped.

## Outputs

Completed native assistant items are parsed with the existing Markdown grammar and indexed in a versioned, per-session JSON file under `outputs/` in Canvas data storage. The index stores only artifact source and display metadata, is written atomically, and is independent of transcript hydration and pane visibility. Missing or malformed indexes are treated as empty. Authenticated, session-scoped reads return lightweight summaries and a single selected source. Fullscreen uses the same Markdown and media restrictions as the transcript.
