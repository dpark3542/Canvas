# Architecture

Canvas is a local browser UI over Pi's public SDK. It is not an agent runtime and it does not launch a Pi CLI/RPC child process.

## Pi integration

`server/agent.ts` creates `AgentSession` instances with Pi's SDK (`createAgentSession`, `SessionManager`, `SettingsManager`, `DefaultResourceLoader`). Pi remains the authority for model/auth resolution, native tools, prompt queues, streaming, compaction, session JSONL and tool results.

Canvas deliberately creates the resource loader with `noExtensions: true`. It does not load Pi extensions, emulate extension UI, or run extension code in the web server. Skills/templates and configured native tools remain Pi resources; arbitrary extension lifecycle/UI is intentionally outside the browser surface.

The active session is an in-process SDK session. A busy session can be detached into a bounded in-process background run while the browser opens another session; it receives no browser commands until resumed. On settlement Canvas disposes it. There is no per-session child process. Do not write the same native Pi session concurrently from Canvas and a terminal: Pi session files are not multi-writer transactions.

Direct SDK events are projected through the shared reducer in `shared.ts`. Native `agent_settled` is the busy/completion authority. A reconnect receives a bounded snapshot and later events over SSE. Prompt preflight reserves switching only until Pi accepts or queues the prompt, preserving native queue semantics without a Canvas scheduler.

## Storage and security

Pi session files remain Pi JSONL files. Canvas does not maintain a transcript database or invent a session format. `SessionManager.listAll()` discovers native sessions; `SessionManager` branches, names and projects native histories. Browser paging only bounds rendered history, never the native model context.

`.canvas/ui.json` contains Canvas-only metadata: folders/preferences, completion receipts, inferred context and bookmarks. The existing `groups`, `sessionGroups`, and `ungroupedCollapsed` keys remain intact. Metadata writes are serialized through a same-directory temporary file/rename and validated on load.

The Node server binds only to `127.0.0.1`. A per-launch fragment token establishes an HttpOnly SameSite=Strict cookie. APIs require that cookie; mutations also require same-origin Origin/Fetch-Metadata checks and `X-Canvas-Request`. CSP, no framing, no CORS and path containment protect the UI server. Browser-visible model data is limited to ID/provider/name/input capability, never provider headers or credentials.

## Sessions and history

Discovery is asynchronous. Bootstrap returns the cached list immediately; Pi's discovery callback publishes a recent-first first page (40 sessions) while the remaining transcript tree is read, then a complete sorted list. A native session created between publications gets one explicit coalesced rescan when opened.

`server/history.ts` pages visible native branch messages (40 messages / 256 KiB target) newest first. Tool results stay with their calls; hidden system/custom messages do not consume the page budget. An oversized message remains whole. Older pages are fetched only after an upward reader gesture. Stable message keys, DOM anchors and scroll-height compensation preserve selection, disclosure state and viewport position during prepends and delayed diagram layout.

A user-only rewrite verifies the current native entry, branches through Pi's `SessionManager`, preserves image attachments and submits the replacement on the new branch. Assistant/tool/shell content has no rewrite endpoint. Rewriting conversation context never undoes filesystem side effects.

## Rendering

The fixed-viewport shell has bounded sidebar, conversation and right-pane scrolling. The start-of-session marker is centered. The sidebar keeps its DOM mounted while collapsed to preserve its own scroll state; reduced motion disables pane/reveal/shimmer animation.

`src/turns.ts` preserves native chronology: prose is always normal conversation content and forms a hard boundary around action groups. Adjacent non-prose reasoning/tool activity collapses into one **Worked** group. While a run is active the group stays folded except for a fixed-height one-line **Working** preview of the latest action, preventing changing action text from moving the page. Settled groups remain folded. Only assistant prose gets a copy button; action summaries do not.

Tool labels, nested calls, argument streaming and durations come from Pi events/results. Canvas does not reinterpret shell commands or translate Bash to PowerShell. Reduced motion and forced-color modes retain readable status text.

Markdown uses Streamdown with code, math and Mermaid plugins. Its DOM is observed only to add bookmark controls to rendered code/diagram blocks; no transcript HTML is persisted by Canvas. Selection/annotations use native Range/Selection and CSS Highlights, preserving rendered Markdown nodes.

## Context, bookmarks and usage

The right pane is closed by default; when opened, its Context and Bookmarks subpanes start expanded. Explicit user statements such as “focus only on X”, “do not edit any files”, and “assume X” are recognized after Pi accepts the native prompt and saved as fixed-grammar context items. Context can be copied or removed. Each rendered code block/diagram has a top-right bookmark toggle; bookmarked entries can be opened or removed from the Bookmarks subpane. Bookmark state is Canvas metadata, not a Pi transcript mutation.

`server/usage.ts` is a Canvas-owned, best-effort Codex subscription display. It obtains the selected session's credential through Pi's `modelRuntime.getAuth('openai-codex')`; no credential reaches HTTP/SSE/the browser or a second auth store. It queries the same private usage/reset-availability endpoints used by Pi's footer, sanitizes them to 5 hr, Week and manual Reset display lines, coalesces/aborts requests and labels unavailable or stale readings honestly. It is display-only and does not reset credits.

## Platform and dependencies

Canvas uses native Node path APIs and works with Pi's native Windows paths. It does not invoke a shell to run Pi and does not translate tool commands. Windows metadata replacement tolerates short antivirus/indexer locks. Browser test installation remains project-local.

Dependencies are intentionally narrow: Pi 1.6.1 SDK, React/React DOM, Streamdown code/math/Mermaid, KaTeX, Vite, TypeScript and project-local Playwright. No database, state library, UI framework or copied Codex runtime is shipped.
