# Canvas

A minimal local-first, Codex-inspired browser UI for **Pi**. Pi remains the agent; Canvas supplies the loopback UI, browser paging and UI-only metadata.

## Run

Requires Node.js **22.19+**. Dependencies and browser downloads stay project-local.

```sh
npm ci
npm run dev
```

Open the private URL printed in the terminal. Its fragment establishes a local HttpOnly cookie and is removed from the address bar. Keep it private. Ctrl+C stops Canvas and its in-process Pi SDK sessions.

```sh
npm run build
npm start
```

`npm start -- --port 5174` changes the port. Canvas always binds to `127.0.0.1`; it is not a remote host.

### Pi setup

Canvas pins project-local Pi 1.6.1 and uses Pi's public SDK directly. It shares native Pi authentication, models, settings, tools, skills/templates and session files; it does **not** start a Pi CLI/RPC child process or load Pi extensions.

Configure authentication through Pi's CLI if needed:

```sh
npm exec -- pi
```

Pi data remains in its normal native location (`~/.pi/agent`, or `%USERPROFILE%\.pi\agent` on Windows, unless `PI_CODING_AGENT_DIR` is set). Canvas does not install anything globally or copy sessions. Native tools have their normal OS permissions; Canvas is not a sandbox. Canvas never translates Bash commands to PowerShell.

## Use

- **Sessions:** create a chat in a working directory or resume a native Pi session. Discovery returns a recent-first first page while the rest loads in the background. Browser history is bounded and loads older messages only when you scroll upward; Pi retains the full native context.
- **Folders:** folders are Canvas UI metadata, independent of working directories. Session menus expose **Rename**; folder menus expose **Rename** and **Remove**. Existing `groups`, `sessionGroups` and `ungroupedCollapsed` metadata remain compatible.
- **Composer:** Enter sends and Shift+Enter adds a newline. Model/thinking choices come from Pi. Paste/attach PNG, JPEG, GIF or WebP images (six max, 8 MiB each, 16 MiB total); image-only sends remain disabled. While Pi works, Enter steers/queues a native prompt; Stop/Escape clears Pi's queue and aborts.
- **Conversation:** assistant prose is normal copyable conversation. Reasoning/tool actions fold into ordered **Worked** groups. During a run, a fixed-height **Working** preview shows only the latest action so changing activity does not move the page. Every action has an icon; action groups have no copy control. A centered top marker marks the beginning once all history is loaded.
- **Edit:** hover a user prompt to fork and resend it as a native Pi branch. Assistant, tool and shell output cannot be rewritten. This changes conversation context, not prior filesystem side effects.
- **Context and bookmarks:** the right pane is closed by default; its Context and Bookmarks sections open when you open it. It infers explicit `focus only on …`, `do not edit any files`, and `assume …` statements after Pi accepts the prompt. Copy/remove context there. Code blocks and Mermaid diagrams have a top-right bookmark toggle; use the Bookmarks pane to open or remove them.
- **Annotations:** select rendered text and choose **Comment** (Ctrl/⌘ Alt M). Highlights preserve DOM selection. The next accepted native prompt includes its quote/comment; annotations can send an otherwise empty draft.
- **Usage:** for a selected `openai-codex` session, Canvas displays sanitized 5 hr, Week and Reset availability lines in the sidebar. Credentials are resolved only through Pi's runtime. This display is best effort and never resets credits.

The desktop shell uses 16px conversation/composer text, 14px session rows and a resizable 284px sidebar. Conversation, sidebar and right pane are independently bounded; the document itself does not scroll. Reduced-motion preferences disable transitions/shimmer.

## Storage and interoperability

- Conversations, native names and branches: **Pi's native JSONL files only**.
- Folders, preferences, inferred context, bookmarks and completion receipts: `.canvas/ui.json` (or `CANVAS_DATA_DIR`), separate from Pi data.
- Unsent text/annotation drafts: browser storage per session; unsent images stay in memory.

**Do not write one session concurrently from Canvas and the Pi CLI.** Pi native session files have no multi-writer transaction protocol. Use them sequentially, then reopen/switch in Canvas to reload CLI changes.

## Check

```sh
npm run check
npm test
npm run build
npm run test:browser:install  # Chromium in this project's .cache/
npm run test:browser
```

Tests use an isolated local OpenAI-compatible fixture and project-local Pi resources; they do not spend provider credits or alter your normal Pi sessions/authentication.

## Key files

| File | Responsibility |
| --- | --- |
| `server/agent.ts` | Direct Pi SDK sessions, lifecycle, queue, branches and background runs |
| `server/usage.ts` | Canvas-owned Codex usage display through Pi runtime auth |
| `server/sessions.ts` | Native discovery/history projection and validated UI metadata |
| `server/index.ts` | Loopback auth, HTTP and SSE |
| `src/App.tsx`, `src/Conversation.tsx` | Browser state, right pane, rendering and anchored history |
| `src/turns.ts`, `src/ToolActivity.tsx` | Ordered folded action activity |
| `shared.ts` | Browser-safe Pi view types and streaming reducer |

See [ARCHITECTURE.md](ARCHITECTURE.md) for lifecycle/security details.
