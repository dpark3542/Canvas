# Canvas

- Never install anything globally. npm dependencies belong in this project's `node_modules`; Python, if needed, must use a project-local venv. Browser downloads belong in `.cache/`.
- Canvas is an interaction layer for Codex app-server, not a new agent harness. Delegate agent behavior and native session storage to Codex.
- Prefer native browser/Node APIs and simple, focused changes. No database, state library, component framework, or speculative abstractions.
- Keep the UI close to Codex: quiet sidebar, readable conversation, rounded composer. Do not add unrelated panels.
- Run `npm run check`, `npm test`, and `npm run build`. Browser tests use `npm run test:browser` (install the browser locally with `npm run test:browser:install`).
