# Codex migration

Completed migration from Pi to Codex app-server JSON-RPC.

- Canvas no longer imports or depends on the Pi SDK.
- `server/codex.ts` owns one persistent `codex app-server --stdio` connection.
- Codex threads replace Pi session files; no Pi session migration is performed.
- Canvas preserves its local HTTP/SSE API, UI metadata, folders, drafts, bookmarks, context annotations, history paging, unread receipts, background runs, image attachments, rename, user-message fork/rewrite, cancellation, model/reasoning controls, tool activity, steering, and native follow-up behavior.
- Codex usage display now uses app-server `account/rateLimits/read`.
- Codex protocol and browser behavior are covered by an in-process app-server test double; real protocol smoke testing (streaming, persisted image input, built-in tool output, native follow-up advancement, rename, fork, resume, and deletion) was performed only in a disposable one-file workspace, with all test threads deleted.

Open design policy: Canvas currently discovers Codex conversations returned by app-server `thread/list`. Whether to filter the sidebar to Canvas-created conversations is intentionally deferred.
