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

`PORT=5174 npm start` changes the port. The server always binds to `127.0.0.1`; it is not intended for remote hosting. Development also uses this same authenticated Node server, not a separate public Vite server. Reload the browser after editing frontend code.

### Pi setup

Canvas pins a project-local copy of Pi 1.6.1, matching the version inspected for this implementation. It shares your existing Pi authentication, models, settings, sessions, skills, templates, tools, packages and supported extensions. It does not modify your existing Pi installation or copy its sessions.

If authentication is not configured, open the local CLI and use `/login`:

```sh
./node_modules/.bin/pi
```

Pi's own auth/config/session **data** remains in its native locations (normally `~/.pi/agent`, or `PI_CODING_AGENT_DIR`). This is not a global dependency installation.

Canvas starts Pi with `--offline` to prevent automatic package/tool downloads and model-catalog refreshes. **Explicit model requests and the requested subscription-usage display still use the network normally.** Already installed resources and cached models are reused. Install any additional dependencies locally yourself. Extensions and agent tools have Pi's usual OS permissions; Canvas is not a sandbox.

## Use

- **New chat:** choose an existing working directory. Alternatively, submit the initial composer prompt to create a chat in the default working directory. The empty-chat composer sits below the heading/workspace badge; after sending, it stays at the bottom.
- **Sessions:** native global discovery across working directories. Click to resume. The app shell stays fixed; the conversation and session list scroll independently, without moving the page. Conversation/composer margins are small and use the available width.
- **Folders:** `+` beside Folders creates a virtual folder, independent of working directories. Drag sessions into folders (including collapsed ones) or back to Unfiled. Moving a session does not switch chats, interrupt generation, or move files. Row options retain a native folder selector for keyboard/touch workflows. Folder options rename/remove it; removing a folder keeps its sessions. Folder and sidebar collapse states persist.
- **Usage:** bottom-left **5 hr** and **Week** rows show percentages **used**, each with its own inline reset time. A separate **Reset** row beneath them mirrors the Pi footer's available manual-reset expiry (`Reset none` when none are available). No credit count, update timestamp, or Pi-version footer. A project-local Pi extension uses the existing TUI footer's private usage and manual-reset availability endpoints, resolving authentication through Pi and publishing only display text through its native RPC widget API. It refreshes on session start, model changes, settled runs and every five minutes. Failed refreshes are explicitly marked stale/unavailable, not zero. Other providers show an unavailable notice. The existing global TUI extension is not changed.
- **Composer:** Enter sends, Shift+Enter inserts a newline. Use the circular stop button or Escape to interrupt. Model and thinking selectors come directly from Pi. The `+` picker lists native Pi extension commands, skills and prompt templates; slash commands still work when typed directly.
- **Conversation:** recent messages load first (chunks target 40 visible messages and 256 KiB; oversized messages/live context stay intact). Scroll up to fetch older history (never automatically just to fill the initial viewport), or use **Load earlier messages**; prepending preserves your reading position, selection, and open tool/thinking blocks. Pi still loads its native session internally—only the browser view is paged, without truncating model context. Streaming Markdown, highlighted code, inline `$…$` and block `$$…$$` math, Mermaid, attachments, thinking and tool executions remain supported. Folded bodies render only when expanded. Raw HTML is not executed and remote images are blocked by CSP.
- **Tool activity:** adjacent native file reads/searches/listings share an **Exploring / Explored** disclosure, with failures kept visible in its summary. Commands use **Running / Ran**, small three-line output previews, and explicit failed/incomplete states. Expand a call for its original arguments, full retained output, result details, and nested tools. Live groups start open; saved groups start folded. Completion never overrides a disclosure you opened or closed.
- **Motion:** quiet two-second running-text shimmer, 180ms sidebar transitions, and brief disclosure/menu/dialog fades. Reduced-motion preferences disable transitions/shimmer and keep status text readable. Streamed tokens and prepended history are not animated.
- **Selection:** place a caret or select text in a message or textarea. **Alt+Shift+↑** expands through word, sentence, paragraph, Markdown container and message boundaries where applicable. **Alt+Shift+↓** reverses those expansions. Backward selections are preserved. Manual selection changes or changed text invalidate shrink history rather than restoring stale DOM ranges. Hidden blocks/diagram internals are excluded.
- **Sidebar shortcut:** Ctrl/⌘ B. All definitions are in `src/shortcuts.ts`.

One session runs at a time, shared by tabs connected to this server. Switching interrupts the outgoing run through Pi. Closing a tab does not stop generation; reopening reconnects to the current run.

### Storage and interoperability

- Conversations and names: **Pi's native JSONL files only**. Use the same file with the Pi CLI, `/resume`, or `--session /path/to/session.jsonl`.
- Folders/preferences: `.canvas/ui.json`, separate from Pi data. Existing v1 keys (`groups`, `sessionGroups`, `ungroupedCollapsed`) are retained so previous grouping/collapse data continues to work without migration. `CANVAS_DATA_DIR` overrides this UI-only directory. Usage readings stay in memory, not in session files or UI metadata.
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

Tests use the real Pi CLI with an isolated local OpenAI-compatible fixture. They do not spend provider credits or modify your sessions/authentication. Browser tests exercise actual DOM Selection/Range, recent-first history, backward pagination/retry, late-response isolation, viewport/disclosure preservation, compact tool states/previews, native nested parallel tools, reduced motion, rendering, folder drag-and-drop (including during generation), fixed-page scrolling, usage alignment, Codex-like composer placement, native extension dialogs, reconnect and interruption. Browser tests require a fresh build.

## Files to change

| File | Responsibility |
| --- | --- |
| `src/App.tsx` | UI state, SSE connection, composer and native Pi selectors |
| `src/Sidebar.tsx` | Sessions, folder drag-and-drop and usage display |
| `src/Conversation.tsx` | Rich messages, thinking, exploration groups, scrolling |
| `src/ToolActivity.tsx`, `src/activity.ts` | Native tool disclosures, readable states, grouping and bounded previews |
| `src/Dialog.tsx` | Native dialogs, including Pi extension prompts |
| `src/styles.css` | Plain CSS, system light/dark appearance |
| `src/selection.ts`, `src/shortcuts.ts` | Semantic expansion and centralized shortcuts |
| `server/index.ts` | Loopback HTTP, authentication, SSE, static/dev serving |
| `server/agent.ts`, `server/rpc.ts` | Active Pi process/session lifecycle and native RPC transport |
| `server/sessions.ts` | Native discovery/projection and atomic UI metadata writes |
| `server/history.ts` | Bounded recent-history snapshots and backward browser pages |
| `extensions/codex-usage.ts` | Native Pi RPC adapter for the existing Codex usage endpoints |
| `shared.ts` | View types and native streaming-delta reducer |
