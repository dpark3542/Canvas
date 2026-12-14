# Canvas TODO

- [ ] **Separate Git state per chat.** Automatically detect repositories a chat is about to edit, even outside its working directory. Give each chat–repository pair its own worktree so multiple chats can edit the same repo without touching the original checkout or each other's changes. A chat can use multiple repos. No manual setup.
- [ ] **Bind arguments to skill boxes.** In `a [ /x b ] [ /y c ] d`, bind only `b` to `x` and only `c` to `y`. Keep `a` and `d` as ordinary message text. The boxes are currently visual; don't claim they isolate execution unless each skill actually runs separately.
- [ ] **Lightweight desktop launcher.** Put Canvas in the Windows system tray and the macOS menu bar. The launcher starts the existing npm server command and exposes only **Open Canvas** (in the default browser) and **Quit** (stops the launcher and its Canvas server). Keep the browser as the entire Canvas UI; no embedded webview or desktop port.
