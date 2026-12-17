# Canvas

- Never install anything globally. npm dependencies belong in this project's `node_modules`; Python, if needed, must use a project-local venv. Browser downloads belong in `.cache/`.
- Canvas is an interaction layer for Codex app-server, not a new agent harness. Delegate agent behavior and native session storage to Codex.
- Prefer native browser/Node APIs and simple, focused changes. No database, state library, component framework, or speculative abstractions.
- Codex native Auto Review is the only permission-review mode in Canvas. Pin `approvalsReviewer: auto_review` at native start, resume, fork, and turn boundaries. Never add manual permission modes, browser approval UI or forwarding, or unconditional grants. Preserve Codex sandbox restrictions.
- Keep the UI close to Codex: quiet sidebar, readable conversation, rounded composer. Do not add unrelated panels.
- Live activity updates use a stable layout slot. All automatic tool-arrival animations must be paint-only through the shared activity motion API; never animate size, spacing, or position of an existing row. Keep the last visible activity until its replacement is ready. Explicit work-log disclosures animate between their actual previous and next layout heights; equal-height replacements must not collapse. Genuinely new content may grow the layout. Test scroll position and row geometry across consecutive calls, including their idle gap.
- Working state and elapsed time come from the native turn lifecycle and server-observed timestamps, not browser mounts. Reconcile missing terminal events against the exact native turn ID using bounded paginated history, even if the thread-level status disagrees; do not treat silence as a stop, issue an interrupt to cure stale UI, or carry a stop request into unrelated later turns.
- An automatic update must prove native loaded threads are idle at its final shutdown boundary, not just trust Canvas's run map. Never force-kill native work for an update. Ignore stale transport-generation events, isolate projection failures, and rejoin the exact native thread before a new explicit prompt after a disconnect or unexpected interruption; never replay a prior prompt automatically.
- Drag and drop is king in the sidebar: moving chats between folders, nesting folders, and moving folders to the top level are drag-and-drop actions. New folders start at the top level; renaming only changes the name. Do not add move menus, destination dropdowns, or parent pickers.
- No description text in Canvas UI. Keep labels, statuses, and actionable errors; omit help copy, descriptions, and explanatory captions.
- Do not add launch flags for Canvas features. Use persistent settings and keep normal start commands unchanged.
- Keep changes within the requested scope. Do not add unsolicited features, UI controls, or alternative workflows.
- Canvas’s displayed patch version comes from first-parent Git history. Keep main fast-forward-only; never force-push it or bump package.json just for the displayed version.
- Run `npm run check`, `npm test`, and `npm run build`. Browser tests use `npm run test:browser` (install the browser locally with `npm run test:browser:install`).
