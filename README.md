# Canvas

A minimal, local-first, Codex-inspired web interface for **Pi**. Pi is still the agent: Canvas adds a sidebar, conversation renderer, composer and selection shortcuts.

## Run

Requires an existing Node.js **22.19+**. Everything is installed **locally**—never globally.

```sh
npm ci
npm run dev
```

Open the **private launch URL printed in the terminal**. Its fragment establishes a local, HttpOnly authentication cookie and is then removed from the address bar. Keep that URL private. Ctrl+C gracefully stops Canvas and its Pi child.

For a built application:

```sh
npm run build
npm start
```

`npm start -- --port 5174` changes the port on every shell (and works with `npm run dev -- --port 5174`). The server always binds to `127.0.0.1`; it is not intended for remote hosting. Development also uses this same authenticated Node server, not a separate public Vite server. Reload the browser after editing frontend code. If an environment variable is preferred on Windows, use `$env:PORT = 5174; npm start` in PowerShell or `set "PORT=5174" && npm start` in Command Prompt.

### Pi setup

Canvas pins a project-local copy of Pi 1.6.1, matching the version inspected for this implementation. It shares your existing Pi authentication, models, settings, sessions, skills, templates, tools, packages and supported extensions. It does not modify your existing Pi installation or copy its sessions.

If authentication is not configured, open the local CLI and use `/login`:

```sh
npm exec -- pi
```

Pi's own auth/config/session **data** remains in its native locations (normally `~/.pi/agent`; on Windows, `%USERPROFILE%\.pi\agent`; or `PI_CODING_AGENT_DIR`). This is not a global dependency installation.

Canvas starts Pi with `--offline` to prevent automatic package/tool downloads and model-catalog refreshes. **Explicit model requests and the requested subscription-usage display still use the network normally.** Already installed resources and cached models are reused. Install any additional dependencies locally yourself. Extensions and agent tools have Pi's usual OS permissions; Canvas is not a sandbox. On Windows, Pi's `bash` tool still needs the shell Pi supports (such as Git Bash); Canvas does not translate agent tool commands. Use Pi's native PowerShell tool when that is the appropriate configured tool.

## Use

- **New chat:** choose an existing working directory. Alternatively, submit the initial composer prompt to create a chat in the default working directory. Native paths work, including `C:\…` and `~\…` on Windows. The empty-chat composer sits below the heading/workspace badge; after sending, it stays at the bottom.
- **Sessions:** native global discovery across working directories. Click to resume. The app shell stays fixed; the conversation and session list scroll independently, without moving the page. Conversation/composer margins are small and use the available width.
- **Folders:** **New folder** sits below **New chat** and creates a folder independent of working directories. There is no manual refresh button: native listings refresh when they change and every 30 seconds. Drag a folder to another header's top/bottom edge to reorder, or into its middle to nest. Folder menus keep only **New subfolder**, rename and removal; Alt+↑/↓ on a folder title is the keyboard reorder alternative. Drag sessions into any folder; collapsed targets/ancestors expand without switching chats or interrupting generation. **Unsorted** is a real, reorderable/nestable default folder, replacing Unfiled. It cannot be deleted; removing another folder sends its sessions to Unsorted and promotes its subfolders. Existing v1 assignments/collapse preferences migrate automatically.
- **Session indicators:** right-side spinner = working, filled dot = finished/unread, check = finished/read. A completion is acknowledged only when Canvas is focused, no dialog covers it, and the conversation is at its actual bottom. Receipts survive reloads/server restarts and are shared across tabs. These describe Canvas-observed runs, not unrelated Pi CLI processes.
- **Usage:** bottom-left **5 hr** and **Week** rows show percentages **used**, each with its own inline reset time. A separate **Reset** row beneath them mirrors the Pi footer's available manual-reset expiry (`Reset none` when none are available). No credit count, update timestamp, or Pi-version footer. A project-local Pi extension uses the existing TUI footer's private usage and manual-reset availability endpoints, resolving authentication through Pi and publishing only display text through its native RPC widget API. It refreshes on session start, model changes, settled runs and every five minutes. Failed refreshes are explicitly marked stale/unavailable, not zero. Other providers show an unavailable notice. The existing global TUI extension is not changed.
- **Composer:** Enter sends, Shift+Enter inserts a newline. Use the circular stop button or Escape to interrupt. Model and thinking selectors come directly from Pi. The aligned `+` button attaches image files; paste images directly too. Type supported native slash commands directly when needed. No redundant Working label or working-directory footer sits under the composer.
- **Steering:** while Pi works, type a message and press Enter or the arrow beside Stop. Pi queues it for its next assistant/tool-turn boundary without aborting the current response. The native queued count survives reconnects; accepted steering is saved in Pi history when delivered. Images and annotations work with steering too. Stop/Escape clears queued messages and interrupts the run. Rejected submissions retain the draft.
- **Images:** paste an image into the composer, or use **Attach images**. Thumbnails can be removed before sending. PNG/JPEG/GIF/WebP are supported: at most six images, 8 MiB each and 16 MiB total. Select an image-capable Pi model. Text is still required unless annotations are present; images alone do not enable an empty send.
- **Conversation:** recent messages load first (chunks target 40 visible messages and 256 KiB; oversized messages/live context stay intact). Scroll up to fetch older history, or focus/click the quiet start marker at the top; it stays a marker rather than cycling through loading labels. Prepending preserves your reading position, selection, and open tool blocks. Pi still loads its native session internally—only the browser view is paged, without truncating model context. Streaming Markdown, highlighted code, inline `$…$` and block `$$…$$` math, Mermaid, attachments, thinking and tool executions remain supported. Raw HTML is not executed and remote images are blocked by CSP.
- **Activity:** one **Worked** log collects each turn's reasoning and tool steps instead of a chain of Thought rows; agent prose always remains in the conversation. While Pi works, only its latest live step is open; earlier work is hidden. When it settles, the full log is folded behind **Worked** without failure counters. Opening it keeps **Worked** in place. Reasoning is a direct brain-marked item in that list, not a second disclosure. Raw arguments, retained output and nested calls remain inspectable after explicitly opening the log. Pi retains nested-call metadata but not always their full output after switching/restarting; Canvas says when output/arguments were not retained.
- **Edit your message:** hover one of your prompts and choose its pencil, including in much older loaded history. Canvas uses native **fork and resend**, retaining its images and generating a new response. Agent replies and other Pi entries offer only copy where applicable. The original session and later messages remain available. This rewinds conversation context, **not filesystem changes**.
- **Annotations:** select rendered conversation text and choose **Comment** (or Ctrl/⌘ Alt M). Yellow highlights show the comment on hover. Cards above the composer jump to the source, loading older pages as needed, or delete the annotation. The next send includes the draft text plus quoted excerpts/comments as a native Pi user prompt. Annotations allow an otherwise empty text box to send. Accepted sends consume the pending cards; the full quotes/comments remain in Pi's message history. If Pi no longer retains a source excerpt, Canvas warns rather than inventing it, and still sends the saved quote/comment.
- **Motion:** quiet two-second running-text shimmer, 180ms sidebar transitions, and brief disclosure/menu/dialog fades. Reduced-motion preferences disable transitions/shimmer and keep status text readable. Streamed tokens and prepended history are not animated.
- **Selection:** place a caret or select text in a message or textarea. **⌘ .** expands and **⌘ Shift .** shrinks on Mac; **Alt+Shift+↑ / ↓** remain available. Expansion follows word, sentence, paragraph, Markdown container and message boundaries where applicable. Backward selections are preserved. Manual selection changes or changed text invalidate shrink history rather than restoring stale DOM ranges. Hidden blocks/diagram internals are excluded.
- **Sidebar shortcut:** Ctrl/⌘ B. All definitions are in `src/shortcuts.ts`.

The desktop scale follows the provided ChatGPT crop: **16px conversation/composer text, 14px session rows and a 284px sidebar**. Drag the sidebar edge or focus it and use arrow keys to resize it (220–480px); its width persists. Canvas retains wide conversations and small side margins.

One session runs at a time, shared by tabs connected to this server. Switching interrupts the outgoing run through Pi. Closing a tab does not stop generation; reopening reconnects to the current run.

### Storage and interoperability

- Conversations and names: **Pi's native JSONL files only**. Use the same file with the Pi CLI, `/resume`, or `--session <session-path>`.
- Folders/preferences/completion receipts: `.canvas/ui.json`, separate from Pi data. Existing v1 keys (`groups`, `sessionGroups`, `ungroupedCollapsed`) are retained; folders add optional `parentId`, Unsorted inherits the old collapse state, and sidebar width is a UI preference. `CANVAS_DATA_DIR` overrides this UI-only directory; relative values resolve from Canvas's working directory and Windows `~\…` is accepted. Usage readings stay in memory.
- Unsent text/annotation drafts: session-scoped browser storage. Unsent images stay in memory, not browser storage; accepted images are stored by Pi in the native session. No second conversation store is introduced.
- Discovery: native default session tree, configured custom directories for discovered workspaces, and custom directories remembered when used in Canvas. Unknown custom directories elsewhere cannot be discovered automatically; create a chat in that working directory once to register its configured directory.
- Pi intentionally does not save empty chats until the first conversation message.

**Use Canvas and the CLI sequentially for a given session.** Pi has no multi-writer session transaction protocol. Stop Canvas's writer by switching to another chat or stopping the server before resuming that file in the CLI; switch away/back in Canvas to reload CLI changes.

### Extension limits

RPC supports select/confirm/input/editor dialogs, notifications, editor text, status and text widgets. Terminal-only components, renderers, themes, shortcuts and custom editors cannot transfer to the browser. Built-in calls have compact summaries; extension output uses native text/image content rather than custom terminal renderers.

Built-in TUI slash commands such as `/login` and `/settings` are not RPC prompt commands. Use the CLI for them; Canvas provides model/thinking/session controls directly. Pi's built-in initial project-trust prompt is unavailable in RPC: saved trust decisions/defaults apply, and untrusted project resources are skipped. Canvas never silently approves projects.

See [ARCHITECTURE.md](ARCHITECTURE.md) for interface findings, lifecycle decisions, dependencies and tradeoffs.

## Check

```sh
npm run check
npm test
npm run build
npm run test:browser:install  # downloads Chromium into this project's .cache/
npm run test:browser
```

Tests use the real Pi CLI with an isolated local OpenAI-compatible fixture. They do not spend provider credits or modify your sessions/authentication. The browser-test wrapper sets its project-local browser path without POSIX inline environment-variable syntax. Browser tests exercise actual DOM Selection/Range, recent-first history, backward pagination/retry, late-response isolation, viewport/disclosure preservation and follow-to-bottom behavior, latest-only live activity, native nested parallel tools, reduced motion, rendering, nested folder reordering/drag-and-drop (including during generation), persisted sidebar resizing, completion receipts, pasted images, annotation highlighting/hover/older-source jumps, old user-prompt forks and native fork vetoes, fixed-page scrolling, usage alignment, ChatGPT-like composer placement, native extension dialogs, reconnect and interruption. Browser tests require a fresh build.

## Files to change

| File | Responsibility |
| --- | --- |
| `src/App.tsx` | SSE/UI state, per-session drafts, receipts and native Pi controls |
| `src/Composer.tsx`, `src/drafts.ts` | Composer, pasted images, annotation cards and draft caching |
| `src/Sidebar.tsx`, `src/SidebarResize.tsx`, `folders.ts` | Folder tree/order, persisted sidebar sizing, session status and usage display |
| `src/Conversation.tsx`, `src/CopyButton.tsx`, `src/turns.ts` | Rich messages, copy-only assistant actions, stable turn work logs and anchored history scrolling |
| `src/Annotations.tsx`, `src/annotations.ts` | DOM text anchors, native CSS highlights, hover/jump and annotation entry |
| `src/ToolActivity.tsx`, `src/activity.ts` | Native tool disclosures and readable execution states |
| `src/Dialog.tsx` | Native dialogs, including Pi extension prompts |
| `src/styles.css` | Plain CSS, system light/dark appearance |
| `scripts/playwright.mjs` | Cross-shell launcher for project-local Playwright browsers |
| `src/selection.ts`, `src/shortcuts.ts` | Semantic expansion and centralized shortcuts |
| `server/index.ts` | Loopback HTTP, authentication, SSE, static/dev serving |
| `server/agent.ts`, `server/rpc.ts` | Active Pi process/session lifecycle and native RPC transport |
| `server/sessions.ts` | Native discovery/projection and atomic UI metadata writes |
| `server/history.ts` | Bounded recent-history snapshots and backward browser pages |
| `server/input.ts` | Bounded native image/annotation prompt validation |
| `extensions/codex-usage.ts` | Native Pi RPC adapter for the existing Codex usage endpoints |
| `shared.ts` | View types and native streaming-delta reducer |
