# Canvas

Canvas is a local browser UI for the **Codex app-server**. It keeps the UI loopback-only and stores only Canvas-owned UI metadata locally; Codex owns authentication, conversations, model execution, tools, and native conversation storage.

## Requirements

- Node.js 22.19+
- Codex CLI installed and authenticated (`codex login status`)

Canvas starts one persistent `codex app-server --stdio` JSON-RPC connection for its lifetime. It does not invoke `codex exec` or start one CLI process per prompt.

## Run

```powershell
npm install
npm run build
npm start
```

Open the private URL printed in the terminal. Its fragment establishes a local HttpOnly cookie and is removed from the address bar. Keep it private. Ctrl+C stops Canvas and its Codex app-server connection.

For development:

```powershell
npm run dev
```

## Behavior

- Create, list, resume, rename, and branch Codex conversations in a working directory.
- Stream text, reasoning, built-in tool activity, output, errors, and cancellation through the Canvas transcript.
- Select a Codex model and reasoning effort; attach PNG, JPEG, GIF, or WebP images (six max, 8 MiB each, 16 MiB total).
- Enter while Codex is working steers the active turn. Follow-up submissions use Codex's native follow-up handling.
- User-message rewrite creates a Codex fork before that turn, preserving the source conversation and image attachments.
- Canvas pages browser history, supports background runs while switching conversations, and retains folders, drafts, context annotations, bookmarks, unread receipts, and preferences.
- Sidebar usage is a best-effort display from `account/rateLimits/read` on the authenticated app-server connection.

Codex sandbox policy remains Codex-owned. Canvas automatically accepts native command, file-change, and permission approval callbacks for the current turn; other app-server requests that require user input remain rejected.

## Storage

- Codex conversations: Codex's native storage (`~/.codex` by default).
- Canvas folders, preferences, inferred context, bookmarks, completion receipts, and private persisted image attachments: `.canvas/` (or `CANVAS_DATA_DIR`).

Pi sessions are not migrated or opened by Canvas.

## Checks

```powershell
npm run check
npm test
npm run build
npm run test:browser
```

Browser tests use an in-process Codex app-server test double and do not spend provider credits.
