# Canvas

Canvas is a local browser UI for the **Codex app-server**. It keeps the UI loopback-only and stores only Canvas-owned UI metadata locally; Codex owns authentication, conversations, model execution, tools, and native conversation storage.

## Requirements

- Node.js 22.19+
- Codex CLI installed and authenticated (`codex login status`)

Canvas starts one persistent `codex app-server --stdio` JSON-RPC connection for its lifetime. It does not invoke `codex exec` or start one CLI process per prompt.

## Run

```powershell
npm start
```

Open the private URL printed in the terminal. Its fragment establishes a local HttpOnly cookie and is removed from the address bar. Keep it private. Ctrl+C stops Canvas and its Codex app-server connection.

Production startup installs locked dependencies if needed and builds the frontend if missing or stale. On an unchanged clean Git checkout, subsequent starts reuse both. Dirty or non-Git checkouts rebuild on startup.

For development (Vite, without auto-update):

```powershell
npm install
npm run dev
```

## Behavior

- Create, list, resume, rename, branch, archive, and delete Codex conversations in a working directory. Archive chat only hides an idle chat in Canvas; it does not change native Codex history. Canvas has no archive view. Delete chat removes Codex history (and may remove spawned subagent chats) without another prompt. Right-click empty space in the session list and choose **New folder** to create a top-level folder immediately. Right-click a folder to create a **New chat** there, or a top-level folder to edit its **Working directory** in place. In **Working directory**, type an absolute path or a path starting with `~` to see matching folders. Right-click **Unsorted** to start a chat in your home directory. A top-level folder’s working directory is inherited by every descendant. Moving a subtree under another folder adopts the destination’s directory, and moving it back to the top level keeps its last inherited directory. A folder’s working directory applies only to new chats. Editing that directory or moving an existing chat leaves the existing chat’s working directory unchanged.
- Press **Shift** twice to open Search All. Search matches literal text in messages, saved notes, ignoring case. Choose a result to preview it, then click **Go to source** to open it in the chat. Use **+** in the search field to list or import JSON sources containing a single object of string keys and string values. Both keys and values are searchable. Imported files and saved notes are searched in the current browser only.
- Click a Markdown file reference such as `[main.ts](./src/main.ts:42)` to open it at that line in desktop VS Code. Absolute paths can refer anywhere on the local filesystem; relative paths (including `../`) resolve from the chat’s working directory. End a folder link with a slash, for example `[Source folder](./src/)`. For a remote Canvas server, click **Settings → VS Code SSH host**, enter your VS Code Remote - SSH alias, and press Enter. Canvas remembers it in this browser for this Canvas URL. Clear it to open local files again.
- Stream text, reasoning, built-in tool activity, output, errors, and cancellation through the Canvas transcript.
- Select a Codex model and reasoning effort; attach PNG, JPEG, GIF, or WebP images (six max, 8 MiB each, 16 MiB total).
- Enter while Codex is working steers the active turn. Follow-up submissions use Codex's native follow-up handling.
- With the conversation pane focused, Up and Down jump to your previous and next sent messages. Text fields keep their normal arrow behavior.
- Scroll away from the bottom to reveal the down arrow above the composer. It jumps to the latest message and resumes following live output.
- Choose a **Review** model beside the reply model to check consequential mistakes privately. Blue annotations attach to the exact claim; their contents are never sent to the reply model. **Off** stops pending reviews and keeps existing annotations.
- Escape closes the frontmost dialog or expanded view first, then an open Working or Worked log on the next press.
- Editing a sent message replaces that turn and later replies in the same Canvas chat. Opening the editor leaves live work running; sending the edit stops the current response before starting the replacement. The edited message keeps its images and uses the current model and thinking level. Earlier versions are retained in Codex, not shown as extra Canvas chats.
- Canvas preloads one recent page for up to five chats per folder. Opening an existing chat reuses that page and resumes with metadata only; older pages load as needed to fill the pane or on scroll. Older Codex versions without paged reads use full resume. It supports background runs while switching conversations, and retains folders, drafts, unread receipts, and preferences.
- Click selectable text or use Ctrl/⌘+. to grow a text selection; Ctrl/⌘+Shift+. shrinks it. Mouse back and forward buttons revisit chats in the current tab.
- In desktop Firefox, allow notifications when Firefox asks on your first send. The browser’s site permission controls delivery. Canvas alerts you to new unread chat updates while a Canvas tab is open; clicking an alert opens that chat. No chat text is included in the alert.
- Sidebar usage is shown only when the Codex home directory contains an `auth.json` file. Canvas checks only file metadata; Codex reads the credentials and reports usage via its app server.
- In Details, submit each private note separately. Notes are followed by Outputs, a persistent newest-first list of newly generated assistant artifacts that opens directly in fullscreen without loading conversation history. Older chats start with an empty list; historical outputs are never backfilled. Escape dismisses one layer at a time, including the right pane before work logs. Both desktop sidebars are resizable. Auto-polish notes in the gear menu sends only submitted notes to a separate model for grammar and formatting; notes never enter the chat.

Canvas requires Codex’s native Auto Review. Codex decides whether to allow or deny requests under its configured sandbox. There is no manual approval mode, approval card, or browser endpoint for granting permissions.

Built-in agent guidance lives in [`prompts/`](./prompts/): root guidance, note polishing, background model checks/transformer, review, progress check-in, and background-command completion/tool guidance.

Canvas sets the [root prompt](./prompts/root-prompt.md) followed by the literal folder prompt texts from outermost to innermost, separated by blank lines, as native Codex developer instructions when creating a chat. The exact combined instructions (including the existing configured developer instructions) are saved privately for that chat and supplied again on native resume or fork, so compaction does not depend on a historical injected message. Folder moves or edits do not change a new chat’s already-saved starting instructions. Existing chats without a saved bundle are migrated on reopen: those previously given folder prompts use their current folder chain because earlier versions did not save the original text; imported chats that never received folder prompts do not gain them retroactively. If configuration fails, the chat does not admit a new message or goal.

## Images and videos in agent replies
To show a screenshot or plot inline, reference it with Markdown, for example `![Build screenshot](./screenshots/build.png)`. Local images may be anywhere on the computer, including hidden directories; relative paths resolve against the chat directory. PNG, JPEG, GIF, WebP, AVIF, BMP, ICO and SVG are served as images without a filename or file-size restriction. Direct HTTPS image URLs also display inline. Use the same syntax for a video, for example `![Demo](./recordings/demo.webm)`. Workspace MP4 and WebM videos play inline with playback controls and no autoplay. Local video playback uses the workspace video resolver.

## Skills and plugins

Type `/` in the composer to find installed Codex skills and plugins. A complete, unique name such as `/imagegen` works without selecting it. Canvas shows these mentions as purple chips. Text you type after a matched skill stays inside its chip as an optional argument. Press Right Arrow at the end or click outside to return to ordinary text. The grouping stays visible after sending. Dollar signs are available for LaTeX. At the start of a message, the same picker offers the built-in `/goal` command.

## Goals

Type `/goal <objective>` in the composer to set a native Codex goal, or type `/goal` to open goal controls. The goal card above the composer shows Codex's current status; its controls can edit, pause, resume, retry a completed goal, or clear the goal. `/goal pause`, `/goal resume`, `/goal retry`, and `/goal clear` work from the composer too.

Goals belong to the Codex thread, not to Canvas UI storage. Codex owns continuation, sandboxing, and approvals. If your Codex build has Goals disabled, run `codex features enable goals` and restart Canvas.

## Version

The header version is derived from the Git revision at build or dev startup. Its patch number counts first-parent commits after Canvas’s first commit; full history is required to compute it.

## Storage

- Codex conversations: Codex's native storage (`~/.codex` by default).
- Canvas folders, preferences, completion receipts, and private persisted image attachments: `.canvas/` (or `CANVAS_DATA_DIR`).


## Checks

```powershell
npm run check
npm test
npm run build
npm run test:browser
```

Browser tests use an in-process Codex app-server test double and do not spend provider credits.

### Automatic updates

On a local `main` checkout with an `origin` remote, run `npm start` and open the printed URL. Auto-update is on by default. Turn it on or off from the gear menu without restarting Canvas. While on, Canvas checks `origin/main` before opening the app and every three minutes after that. If Git is unreachable at startup, Canvas opens the local version. It installs dependencies and builds a candidate in a separate worktree, then waits for active and queued work to finish. Saved prompt text and annotations stay in the browser and do not block an update. Pending images, unfinished annotation or note edits, and drafts the browser could not save still block it. The **Updating Canvas** screen blocks input during the restart. The browser reloads once Canvas is ready, keeping the same URL and reopening the chat. The update launcher also switches to the new version without changing the URL or signing out open tabs. A launcher started before launcher handoff was added needs one normal restart to pick it up.

Local changes and divergent history are never overwritten. If preparing an update fails, Canvas retries it on a later check without stopping the current app. If a candidate cannot launch, Canvas restarts the prior version. Auto-update runs newly fetched project code and dependency scripts. Turn it off for any origin you do not trust. On other branches or outside a Git checkout, the production launcher runs without auto-updates. `npm run dev` never checks for updates. An update runs its built production assets from the staged worktree; a later manual `npm start` prepares the advanced local checkout before serving it.

### Tool rendering rules

Click a tool row for its formatted input and output, or switch to **Raw** to see the data retained by Canvas. A shell call with recognizable separate commands shows one row per command inside one clickable group. Its output stays together if Codex did not provide separate results.

**Settings → Tool rendering** lists Starlark registrations. Create a JSON registration and a corresponding `.star` file in `.canvas/tool-rendering/` (or the `tool-rendering/` subdirectory of `CANVAS_DATA_DIR`). For example, `npm.json`:

```json
{
  "id": "npm",
  "match": "shell",
  "targets": ["npm", "npx"],
  "script": "npm.star"
}
```

`npm.star`:

```python
def render(ctx):
    argv = ctx["args"].get("argv") or []
    if len(argv) > 2 and argv[1] == "run":
        return {"icon": "npm", "headline": ctx["phase"] + " script: " + argv[2]}
    return {"icon": "npm", "headline": ctx["phase"] + " " + ctx["command"], "output": "text"}
```

A registration matches an exact shell executable, native tool name, or MCP `server/tool`. Use `target` for one name or `targets` for aliases. User registrations take precedence over bundled scripts; exact shell matches precede native shell-tool matches within each group. Duplicate user IDs or normalized targets are rejected. Scripts are relative, regular UTF-8 `.star` files within the registration directory; symlinks are not supported.

The immutable `ctx` dictionary has `name`, `phase`, `state`, `target` (display target), `command` (display shell command), `args` (native input with derived shell fields where available), and `facts` (parsed semantic facts). Literal shell invocations expose `args.argv`, Python module/script/inline source identity, SQLite database and Java target when known. Missing information stays missing. Use `.get()` for optional fields and return `None` to keep the generic presentation. The original command and native arguments/results remain available in Raw and copying.

Return a dictionary containing any of `headline`, `label`, `hint`, `icon`, `input`, `output`, `language`, or `log`. A full `headline` takes precedence over `label` and `hint`. Input renderers: `auto`, `text`, `json`, `python`, `javascript`. Literal Python and Node.js source is formatted on demand (Ruff and Prettier); Raw and Copy retain the original command. Output renderers: `auto`, `text`, `json`, `code`, `numbered-lines`, `search-results`, `git-status`, `git-diff`. Log styles: `cargo`, `rustc`, `compiler`, `pip`. Return a supported language with code output. Invalid output, script errors, or missed execution budgets fall back to generic rendering.

Use a named icon, a single emoji, or an explicitly declared local image asset. For example, add `"icons": {"logo": "icons/npm.svg"}` to the registration and return `{"icon":"asset:logo"}` in the script. Only declared assets can be loaded from the authenticated icon endpoint; scripts cannot read files or request arbitrary paths. Absolute and home-relative image paths are independent of the chat directory; relative ones resolve against the registration directory. SVG, PNG, JPEG, GIF, WebP, AVIF, BMP and ICO images up to 2 MiB are supported.

Scripts run in a dedicated worker using the bundled Starlark WebAssembly interpreter with immutable inputs, a 32 MiB linear memory ceiling, interpreter heap/tick/call-stack limits, an execution watchdog and bounded source, context and result sizes. No filesystem, network, subprocess, module loader or host APIs are exposed. Compiled scripts and results are cached. Regular Canvas builds do not require Rust; see `runtime/starlark/README.md` for rebuilding the interpreter.

Adding, editing or removing a registration or script updates open chats and Settings automatically. Bundled presentation scripts and registrations live in `tool-customizations/`. Legacy declarative configurations and saved `ui.json` rules are ignored, without automatic migration; old files are not deleted from disk.
