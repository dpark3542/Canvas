# Architecture

Canvas is a browser UI over Pi, not an agent implementation.

## Integration decision (Pi 1.6.1)

Inspected the installed SDK/RPC docs, compiled implementations and declarations for `AgentSessionRuntime`, `SessionManager`, `RpcClient`, RPC mode, resource discovery and CLI startup, plus the checked SDK/RPC examples. The installed implementation is authoritative.

- **RPC child process:** Pi's actual CLI initializes authentication, providers, settings, skills, templates, tools, built-in codemode/tool-search/MCP and extensions. Its native runtime handles session replacement and per-session working directories. Isolation also accommodates extensions that use process-wide state.
- **SDK, only for storage APIs and types:** `SessionManager.listAll()` discovers native sessions; `SessionManager.inMemory()` projects RPC entries for display. Conversation/name/fork writes use Pi's own CLI/RPC or `SessionManager`, never a home-grown JSONL format. Editing a user prompt creates a native fork; there is no second transcript store or in-process agent.
- **Why not an in-process SDK session?** SDK defaults do not load all CLI built-ins. Matching CLI bootstrap, extension UI and process-wide workspace behavior requires more host code.
- **Why a small stdio adapter instead of `RpcClient`?** In 1.6.1 it has no public extension-UI response method or process-exit subscription, and stops with a one-second forced-kill deadline. Canvas needs dialogs, explicit lifecycle handling and time for credential writes. The adapter uses Pi's existing JSONL commands/events unchanged, not a new agent protocol.

Only one session runs at a time. Switching stops the outgoing run through Pi's native runtime. Starting a session in another working directory replaces the child process. Closing a browser tab does not stop a run; stopping the server gracefully shuts down Pi. Reconnecting receives an in-memory snapshot, followed by native Pi events. During fork/switch transitions, transcript deltas still reduce on the server but wait for the new session snapshot before reaching the browser. Native editor-text updates are deferred/tagged with their destination session, so a fork cannot overwrite the original draft. Completion ownership is captured at native run start rather than inferred from whichever session is open when persistence finishes; an unbound early extension run is not attributed to the outgoing file.

## Boundaries

- `server/`: native Node HTTP, process lifecycle, native session discovery, browser-history paging, UI metadata.
- `src/`: React UI, streaming transcript display, Markdown and DOM selection.
- `shared.ts`: view types and the reducer that assembles native streaming deltas. Used by the server for reconnect snapshots and by the browser for live display.
- `extensions/codex-usage.ts`: a project-local native Pi extension loaded explicitly into the RPC child. It monitors Codex subscription usage and publishes display text through Pi's existing widget API.
- `.canvas/ui.json`: UI-only folders, preferences and completion/read receipts, separate from Pi sessions. Original v1 grouping keys remain compatible; folders add optional `parentId`.
- Browser storage: session-scoped unsent text/annotation drafts, not transcripts. Unsent images remain in memory. Accepted messages/images/annotation text belong to Pi's native history.

Authentication stays in Pi; model definitions are projected to ID/provider/display name and public input capabilities so provider headers do not reach the browser. Transcripts/tool output can naturally contain sensitive information, just as in the CLI. The server binds only to IPv4 loopback. A per-launch secret in the printed URL fragment establishes an HttpOnly, SameSite=Strict cookie. Every API request requires that cookie. Host/Origin/Fetch-Metadata checks, a required custom header for mutations, no CORS, CSP and no framing protect browser agent-control endpoints.

## Platform behavior

Canvas launches Pi's package-declared JavaScript entry through `process.execPath`, never a POSIX shell or a platform-specific `.bin` shim. Node URL/path APIs carry native Windows paths through the server, and the child has `windowsHide` set so launching Canvas does not create an extra console window. Inherited Pi-session environment variables are removed case-insensitively before spawning the child; Ctrl+Break follows the normal shutdown path on Windows.

Working-directory expansion accepts Pi's Windows `~\…` form as well as `~/…`. UI metadata still uses a same-directory temporary file and rename; Windows-only retry handles short antivirus/indexer locks without changing Pi session storage. Browser-test scripts set their project-local Playwright browser directory in a Node wrapper rather than POSIX `NAME=value command` syntax, and their fixture activity tool does not depend on a POSIX shell.

Pi remains responsible for native tool availability and command syntax. In particular, Canvas does not translate Bash commands into PowerShell; configure a shell supported by Pi or use Pi's PowerShell tool where appropriate.

## Dependencies

- Pi 1.6.1 (project-local, pinned): native storage APIs/types and the actual CLI used as the RPC child; shares existing Pi configuration, not the CLI installation.
- React / React DOM: small declarative UI with built-in state and accessible native controls.
- Streamdown + its code/math/Mermaid plugins: incremental Markdown repair/rendering, Shiki highlighting, KaTeX math and Mermaid diagrams. These are concrete requirements, not a general component framework. Plain CSS styles the rendered DOM; no Tailwind dependency is added.
- KaTeX: local fonts/CSS. An override pins 0.18.2 throughout the math/Mermaid dependency tree to fix GHSA-238p-pmpm-9mq7 (the plugins' older transitive ranges otherwise retain an affected release). Rendering is covered by browser tests.
- Vite: TSX and browser asset build; development middleware on the same Node server. No frontend framework/plugin required.
- TypeScript and type declarations: static checking. Node runs erasable TypeScript directly; no runtime transpiler/server framework.
- Playwright (development only): real-browser tests of Selection/Range, streaming rendering and the application flow. Browser binaries are project-local.

## Compatibility limits

- RPC supports extension dialogs, notifications, text widgets/status and editor text. Custom TUI components, terminal input/shortcuts/themes and TUI renderers do not transfer to the browser. Canvas displays raw native tool results instead.
- Built-in TUI slash commands are not RPC commands. Extension commands, skills and templates do work through `prompt`. Login remains Pi CLI's responsibility.
- RPC cannot show Pi's built-in initial project-trust prompt. Existing native trust/defaults apply; untrusted project resources are skipped. Canvas does not silently pass `--approve`.
- Pi intentionally does not save empty sessions until the first conversation message. Empty drafts can disappear on switching/restart, exactly as in the CLI.
- Do not write the same session concurrently from Canvas and a CLI. Native session files do not offer a multi-writer transaction protocol.
- Pi starts with `--offline` to honor the local-only installation rule: no automatic missing-package/tool downloads or catalog refreshes. Existing resources/cached models load normally; explicit inference requests still work.
- A cross-workspace new chat first invokes native `new_session` so extensions can veto it, then restarts the child in the chosen directory. This briefly creates an unsaved empty runtime in the outgoing directory; native session storage does not create a file for it.
- Discovery covers Pi's standard global session tree, configured custom directories of discovered workspaces and custom directories remembered when used through Canvas. Pi cannot discover arbitrary unknown custom directories elsewhere on disk.

## Rendering and selection

The server and browser assemble Pi's delta-only RPC events with one shared reducer. `message_end` replaces partial content, and only `agent_settled` ends the busy state. A reconnect gets the latest-message snapshot plus pending extension dialogs. RPC history snapshots apply at the exact `get_entries` response position to avoid losing later events in the same stdout chunk. The native in-memory `SessionManager` selects the raw active branch for display, retaining pre-compaction messages and leaving context edits model-only.

`server/history.ts` pages this existing in-memory view, not Pi's model context or JSONL files. Initial/reconnect snapshots target the most recent 40 visible messages and 256 KiB. A single oversized message or an active assistant/tool context is kept intact. Hidden system/custom messages do not consume pages; tool results and nested executions accompany their calls. Session-open HTTP responses acknowledge only state/cwd, leaving history delivery to the ordered SSE snapshot rather than sending it twice. An authenticated `/api/history` read supplies earlier chunks using active-session/revision-bound cursors; a branch reload invalidates old cursors. No new Pi command or storage format is introduced. Pi still loads its full native session, so this does not eliminate Pi's own resume/bootstrap cost.

The browser prepends older pages near the scroll top after an upward gesture, with a keyboard-accessible quiet marker/load-retry control rather than rapidly changing visible loading text. A short initial chunk does not automatically fetch large older messages just to fill the viewport. Stable absolute message positions preserve DOM selection and open disclosures; a viewport anchor handles both prepends and delayed content-size changes. It follows new output only while the reader is at the bottom; an older reader, text selection, upward gesture or keyboard scroll retains its anchor. An explicit **Worked** toggle records its own control as the anchor so newly mounted activity expands in place instead of pushing the reader to the conversation bottom. Late responses cannot enter another session. Folded thinking/tool bodies are not mounted or parsed until expanded. On a measured existing session, browser transcript payload fell from 30.7 MB/1,791 native messages to 234 KB/13 visible messages; native history stayed intact.

Discovery still uses Pi's native APIs. Known paths are indexed from discovery so opening one does not first re-read every other session. Concurrent listings share a scan and repeat if a native change arrives mid-scan; sidebar prompt previews are bounded independently of stored conversation content.

### Tool activity and motion

`src/turns.ts` collects reasoning and tool calls into one work log per user turn; assistant text remains ordinary visible conversation content even when Pi emitted it beside a tool call. Conversation articles retain their absolute keys/DOM positions rather than being reparented into a giant disclosure. A small membership map preserves turn disclosure identity when an older page finally introduces the preceding user prompt. While busy, only the latest active reasoning/tool step opens and updates from native deltas; earlier work is hidden. On settlement, the complete log folds behind one **Worked** control without aggregate failure counts. Opening it renders reasoning directly as a brain-marked list item, not a nested disclosure. Explicit inspection/selection can pin a step after opening the log; the work-log toggle collapses all pins. Expensive tool bodies remain lazy, including when the outer work log is hidden.

`src/activity.ts` supplies native action labels/states without guessing shell-script semantics or changing execution. Call IDs remain stable through argument streaming, parallel completion and authoritative endings. Durations use Pi's actual measurements; legacy history gets no invented clock. A settled run or historical unfinished call cannot stay animated merely because a newer turn starts. Nested metadata in stored `ToolResult.nestedCalls` restores call names, retained arguments, statuses and measurements, while live results remain authoritative in memory. Pi does not store full nested outputs; missing arguments/output are explicitly labeled, not invented.

Motion is plain CSS: 180ms sidebar width/slide transitions, disclosure chevrons and surface fades, 120ms hover/focus changes, and a two-second text shimmer only for active states. The sidebar stays mounted to retain its scroll state and is immediately `inert`/hidden from accessibility when collapsed. Reduced motion disables transitions and animation and restores static readable status text; forced-color mode also gets plain text. No token-by-token or history-insertion animation is used, and the existing resize/viewport anchor remains authoritative.

Selection uses `Intl.Segmenter` and the rendered DOM's paragraph/list/quote/table/code boundaries. Native Selection/Range maps visible UTF-16 text offsets back to nodes; textarea selection uses its native offsets. Expansion history stores offsets and direction, not mutable live Range objects. It invalidates when text or manual selection changes. No editor framework or selection library.

## Editing user prompts through native forks

The inspected Pi 1.6.1 RPC exposes `fork` for user messages but no arbitrary-message edit command. Canvas deliberately exposes editing only for user prompts. `POST /api/rewrite` is session/revision/position bound; the server resolves the actual stable entry ID from fresh native `get_entries`, rejects busy/stale/non-user targets, and reserves prompt submission during asynchronous input hooks/image normalization before `agent_start`.

An edit uses native `fork`, preserves `session_before_fork` vetoes, and resends replacement text with the original image attachments. Later messages remain in the original session; the new branch gets a newly generated Pi response. Assistant replies, tool output, shell output, custom messages and summaries have no edit endpoint or UI action. This rewinds conversation context, not the working directory, and does not undo or repeat tool/file side effects. Native configuration, resources, extensions, auth and CLI interoperability remain in the real Pi process.

## Message steering

Composer submissions use native `prompt` with `streamingBehavior: "steer"`. Pi starts an idle run or queues input during streaming; Canvas does not interrupt/restart the model or implement a separate scheduler. Extension commands keep their native immediate handling. Native `queue_update` events update the pending count in both server snapshots and the browser; state responses apply at their exact JSONL position so later queue changes cannot be overwritten. Enter and a steering submit button remain available beside Stop during work. Stop keeps the existing native clear-queue-before-abort behavior. Drafts clear only after native acceptance; images/annotations follow the same validated prompt path.

## Images, annotations and draft input

The composer accepts native `File` clipboard/picker images and shows removable thumbnails. `server/input.ts` strips UI fields and validates canonical base64, PNG/JPEG/GIF/WebP signatures, six-image/8 MiB-each/16 MiB-total limits. Prompt requests have a separate 24 MiB transport cap while ordinary text remains 1 MiB. Only declared image-capable models accept images. Pi performs its normal image normalization/resizing and writes accepted content to native messages. No media database/upload service is introduced.

Annotations use the existing visible DOM text/UTF-16 span mapping, a quote plus short prefix/suffix context, and stable absolute message/block/tool keys. Native CSS Custom Highlights paint yellow without wrapping/replacing text nodes, preserving DOM selection and Markdown rendering. Mutation/resize observers re-anchor after streaming, lazy disclosure mounting, layout changes and paging. A source jump loads missing earlier pages, reveals the relevant step/ancestor tool disclosures, and scrolls within the conversation. Hover shows the comment; keyboard-accessible cards jump/delete. Missing excerpts get an explicit notice while the saved quote/comment remain sendable. Image/diagram internals are not text anchors.

`src/drafts.ts` caches unsent text/annotation drafts per native session in browser storage; images stay in memory. Drafts do not cross sessions/branches. The next accepted send consumes only its submitted images/annotations, preserving anything added meanwhile. `annotatedPrompt` turns text plus quoted excerpts/user comments into one ordinary native Pi user prompt, with no second model context channel. Annotations, and only annotations, allow an empty text box to send; image-only empty submissions remain disabled. Accepted quotes/comments then live in Pi history, not a comment database.

## Completion/read indicators

Native `agent_start/agent_settled` remain the authority for working/finished state. Canvas stores only monotonic completion/read timestamps per session file in UI metadata. A matching completion nonce is required to acknowledge it; an old tab cannot clear a newer notification. The viewer must be focused/visible, unobscured by dialogs, idle and actually at the conversation bottom. A committed-DOM check and scroll/resize callbacks avoid marking new output read while the user is selecting or anchored above it. The sidebar shows a working ring, unread dot, or read check. The state is shared across tabs and survives restarts. Unknown imported history starts without an unread alert. Canvas does not claim to monitor arbitrary external CLI processes or run multiple agent sessions in parallel.

## Usage integration

The installed `openai-codex-usage-footer.ts` was inspected in full. Its startup/timer/footer are TUI-only, it exports no usage reader, and RPC's `setFooter()` is a no-op. The global extension is left untouched. A small local Pi extension uses the same private usage and reset-availability endpoints, with `ctx.modelRegistry.getProviderAuth()` for native credential resolution/refresh. It publishes 5 hr and Week rows with their inline automatic reset times, followed by a separate Reset row matching the Pi footer's earliest available manual-reset expiry. Known empty availability displays `Reset none`; failed lookup displays `Reset unavailable`, never a false zero/none. Like the Pi footer, this is an availability/expiry display, not a reset activation control. No credit count, update timestamp or sidebar Pi-version label is shown. No second authentication store or browser-side credentials are introduced. This is a provider-specific display, not a restriction on selectable agent providers/models.

Only sanitized, formatted strings cross Pi's standard `setWidget('canvas.usage', lines)` RPC channel. Existing SSE/snapshot widget handling carries them to the sidebar; no quota HTTP endpoint or new agent protocol is needed. Requests are coalesced, bounded by a timeout and aborted on shutdown/model changes. Stale readings are labeled, missing data is never represented as zero, and native session files remain unchanged. The best-effort private endpoints can change or become unavailable.

## Layout and folders

The app is a fixed viewport shell with explicitly bounded scrolling panes. The conversation establishes a positioning context so absolutely positioned accessibility/rendering nodes cannot create document-level overflow. Conversation and composer use the available width with small side margins. The desktop sidebar has a persisted 220–480px pointer/keyboard resize handle; mobile retains its fixed overlay. Native HTML drag-and-drop moves known session paths between folders, expands target ancestors and never changes the active Pi session. Folder headers accept before/inside/after drops for sibling order and nesting; Alt+↑/↓ on a folder title is the keyboard reorder alternative, while a session menu provides its accessible folder selector. Cycles, missing parents and excessive depth/count are rejected server-side. A real reserved-ID Unsorted folder inherits legacy Unfiled collapse state and receives unassigned chats; it can move/nest/rename but cannot disappear. Removing other folders preserves sessions and promotes children. Native listings refresh on their change event and a 30-second cadence rather than requiring a manual control. Storage remains version 1 with `groups`, `sessionGroups` and mirrored `ungroupedCollapsed` keys.

## Visual reference

Official references reviewed in November 2026:
- https://openai.com/codex/ — Designed/Built product screenshots.
- https://developers.openai.com/codex/app/ — additional composer posters and actual app frames from the `proactive-teammate-v2` demo, including the full sidebar/chat/composer view.
- https://developers.openai.com/codex/app/features/ and https://developers.openai.com/codex/app/settings/ — official navigation/menu and light/dark appearance illustrations (not captured running-app screenshots).

The public [openai/codex](https://github.com/openai/codex) source was also inspected at revision `8cae463a69aced7705440acaaa9c9cba2d36e056`. It contains the CLI/TUI and shared backend/app-server, **not the desktop frontend's components/styles**; its desktop-app module installs/launches a separate application. It is a behavioral reference, not desktop UI source. Relevant paths under `codex-rs/tui/src/`:
- [`history_cell/activity_group.rs`](https://github.com/openai/codex/blob/8cae463a69aced7705440acaaa9c9cba2d36e056/codex-rs/tui/src/history_cell/activity_group.rs) and `activity_details.rs`: stable ordered calls and retained interleaved reasoning.
- `exec_cell/render.rs`, `exec_cell/compact.rs`, and `history_cell/activity_preview.rs`: readable action verbs, adjacent exploration groups, and a three-line command preview with full local disclosure.
- [`motion.rs`](https://github.com/openai/codex/blob/8cae463a69aced7705440acaaa9c9cba2d36e056/codex-rs/tui/src/motion.rs), `shimmer.rs`, and `app/pane_motion.rs`: explicit reduced-motion fallbacks, two-second shimmer and 180ms pane motion.

Canvas's TypeScript/CSS implementation is original; no Codex runtime, desktop bundle, or copied Rust implementation is shipped. The source's Apache-2.0 license/NOTICE were reviewed. Desktop visuals continue to use the official captures/demos above rather than claiming the TUI is the desktop implementation.

Research assets and Canvas comparison captures (including `canvas-tool-activity.png`) are saved locally in `.reference/`, which is not served by Canvas. The additional pass informs the centered empty-chat composer, right-aligned compact model/thinking controls, title-adjacent menu, subtle rounded main-pane edge, and correctly aligned nested folder rows. The user-provided `Screenshot 2026-11-28 at 8.52.33 AM` crop additionally informs the larger scale: 16px conversation/composer text, 14px session rows, a 284px sidebar and proportionate controls/code. This is a typography/layout change, not page zoom. The requested wide conversations and small side margins remain. New captures include `canvas-thinking-live.png`, `canvas-annotations.png` and `canvas-larger-layout.png`. Canvas keeps its own branding and real Pi controls: no fake permission/microphone controls, OS chrome, unrelated navigation rail, IDE or review panels.
