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

### Auto shutdown hook

Auto shutdown defaults to off. Turn it on in **Settings → Auto shutdown**, then set the absolute path to a trusted local script in **Hooks → Canvas Hooks**. Turning the setting off hides Canvas Hooks and stops scheduling without clearing the saved path. The path is stored in `~/.canvas/hooks.json` (on Windows, `%USERPROFILE%/.canvas/hooks.json`). There are no launch flags and saving does not require a restart.

On success, the script should print one timezone-qualified timestamp (for example, `2026-12-11T23:00:00Z`) or `null` for no scheduled shutdown. Canvas checks again one minute before the reported deadline, or on the next check if the deadline is already less than a minute away. A later timestamp moves the cutoff. If the timestamp is unchanged, Canvas stops at that deadline without calling the script again. The countdown appears beside Hooks. A confirmed deadline interrupts active work instead of waiting for chats, the queue, or browser tabs to become idle. While the countdown is active, a visible, supported browser tab requests a screen wake lock. Hidden tabs and remote hosts are not kept awake by this API.

A missing, invalid, or earlier timestamp, a nonzero exit, or a ten-second timeout keeps Canvas running. Canvas retries after one minute. An exit code alone no longer schedules shutdown. This closes Canvas and its Codex connection, not the machine.

JavaScript scripts run with the same Node executable as Canvas. Shell scripts (`.sh`) use Bash if available; Windows PowerShell scripts (`.ps1`) use the installed Windows PowerShell and its normal execution policy. Other executable files run directly. The script runs from Canvas's launch directory with your local account permissions. Use a script you trust, ideally outside directories your agents can edit.

## Behavior

- Create, list, resume, rename, branch, archive, and delete Codex conversations in a working directory. Archive chat only hides an idle chat in Canvas; it does not change native Codex history. Canvas has no archive view. Delete chat removes Codex history (and may remove spawned subagent chats) without another prompt. Right-click empty space in the session list and choose **New folder** to create a top-level folder immediately. Right-click a folder to create a **New chat** there or edit its **Working directory** in place. In **Working directory**, type an absolute path or a path starting with `~` to see matching folders. Right-click **Unsorted** to start a chat in your home directory. A folder’s working directory applies only to new chats. Editing that directory or moving an existing chat leaves the existing chat’s working directory unchanged.
- Press **Shift** twice to open Search All. Search matches literal text in messages, saved notes, Context, and bookmark labels, ignoring case. Choose a result to preview it, then click **Go to source** to open it in the chat. Use **+** in the search field to list or import JSON sources containing a single object of string keys and string values. Both keys and values are searchable. Imported files and saved notes are searched in the current browser only.
- Click a Markdown file reference such as `[main.ts](./src/main.ts:42)` to open it at that line in desktop VS Code. End a folder link with a slash, for example `[Source folder](./src/)`. For a remote Canvas server, click **Settings → VS Code SSH host**, enter your VS Code Remote - SSH alias, and press Enter. Canvas remembers it in this browser for this Canvas URL. Clear it to open local files again.
- Stream text, reasoning, built-in tool activity, output, errors, and cancellation through the Canvas transcript.
- Select a Codex model and reasoning effort; attach PNG, JPEG, GIF, or WebP images (six max, 8 MiB each, 16 MiB total).
- Enter while Codex is working steers the active turn. Follow-up submissions use Codex's native follow-up handling.
- Editing a sent message replaces that turn and later replies in the same Canvas chat. The edited message keeps its images and uses the current model and thinking level. Earlier versions are retained in Codex, not shown as extra Canvas chats.
- Canvas preloads one recent page for up to five chats per folder. Opening an existing chat reuses that page and resumes with metadata only; older pages load as needed to fill the pane or on scroll. Older Codex versions without paged reads use full resume. It supports background runs while switching conversations, and retains folders, drafts, Context, bookmarks, unread receipts, and preferences.
- Click selectable text or use Ctrl/⌘+. to grow a text selection; Ctrl/⌘+Shift+. shrinks it. Mouse back and forward buttons revisit chats in the current tab.
- In desktop Firefox, allow notifications when Firefox asks on your first send. The browser’s site permission controls delivery. Canvas alerts you to new unread chat updates while a Canvas tab is open; clicking an alert opens that chat. No chat text is included in the alert.
- Sidebar usage is shown only when the Codex home directory contains an `auth.json` file. Canvas checks only file metadata; Codex reads the credentials and reports usage via its app server.
- Details → Context collects only explicit assumptions and hard limits on agent actions in the background and silently carries them across turns. Edit or remove entries in Details; use the gear below Usage to enable Context (off by default) or pause it without deleting the list.
- In Details, submit each private note separately. Notes are followed by Bookmarks and Context. Both desktop sidebars are resizable. Auto-polish notes in the gear menu sends only submitted notes to a separate model for grammar and formatting; notes never enter the chat.

Canvas requires Codex’s native Auto Review. Codex decides whether to allow or deny requests under its configured sandbox. There is no manual approval mode, approval card, or browser endpoint for granting permissions.

Canvas silently injects the [root prompt](./root-prompt.md) first, then configured folder prompts from outermost to innermost, before a new session starts work. If Codex cannot confirm those prompts, Canvas holds the message or goal so you can retry.

## Images and videos in agent replies
To show a screenshot or plot inline, reference it with Markdown, for example `![Build screenshot](./screenshots/build.png)`. PNG, JPEG, GIF, and WebP files up to 12 MiB are supported. Use the same syntax for a video, for example `![Demo](./recordings/demo.webm)`. Workspace MP4 and WebM videos play inline with playback controls and no autoplay. Files outside the workspace and remote embeds aren’t loaded.

## Skills and plugins

Type `/` in the composer to find installed Codex skills and plugins. A complete, unique name such as `/imagegen` works without selecting it. Canvas shows these mentions as purple chips. Text you type after a matched skill stays inside its chip as an optional argument. Press Right Arrow at the end or click outside to return to ordinary text. The grouping stays visible after sending. Dollar signs are available for LaTeX. At the start of a message, the same picker offers the built-in `/goal` command.

## Goals

Type `/goal <objective>` in the composer to set a native Codex goal, or type `/goal` to open goal controls. The goal card above the composer shows Codex's current status; its menu can edit, pause, resume, or clear the goal. `/goal pause`, `/goal resume`, and `/goal clear` work from the composer too.

Goals belong to the Codex thread, not to Canvas UI storage. Codex owns continuation, sandboxing, and approvals. If your Codex build has Goals disabled, run `codex features enable goals` and restart Canvas.

## Version

The header version is derived from the Git revision at build or dev startup. Its patch number counts first-parent commits after Canvas’s first commit; full history is required to compute it.

## Storage

- Codex conversations: Codex's native storage (`~/.codex` by default).
- Canvas folders, preferences, inferred context, bookmarks, completion receipts, and private persisted image attachments: `.canvas/` (or `CANVAS_DATA_DIR`).


## Checks

```powershell
npm run check
npm test
npm run build
npm run test:browser
```

Browser tests use an in-process Codex app-server test double and do not spend provider credits.

### Dev updates

On a local `main` checkout with an `origin` remote, run `npm run dev` and open the printed URL. Auto-update is on by default. Turn it on or off from the gear menu without restarting Canvas. While on, Canvas checks `origin/main` before opening the app and every three minutes after that. If Git is unreachable at startup, Canvas opens the local version. It installs dependencies and builds a candidate in a separate worktree, then waits for active and queued work to finish. Saved prompt text and annotations stay in the browser and do not block an update. Pending images, unfinished annotation or note edits, and drafts the browser could not save still block it. The **Updating Canvas** screen blocks input during the restart. The browser reloads once Canvas is ready, keeping the same URL and reopening the chat. The update launcher also switches to the new version without changing the URL or signing out open tabs. A launcher started before launcher handoff was added needs one normal restart to pick it up.

Local changes and divergent history are never overwritten. If preparing an update fails, Canvas retries it on a later check without stopping the current app. If a candidate cannot launch, Canvas restarts the prior version. Auto-update runs newly fetched project code and dependency scripts. Turn it off for any origin you do not trust. On other branches or outside a Git checkout, the dev launcher runs without auto-updates.
