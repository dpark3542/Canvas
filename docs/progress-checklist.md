# Long-run progress prototype

Canvas shows structured Codex plan updates after 90 seconds. The first checklist
can have just one step remaining. It updates in the Working row and folds
into Worked when that activity ends. It is retained in the live transcript;
Codex history does not return these notifications when loading a thread from disk.

To request a checklist after 90 seconds, add a Codex `PostToolUse` hook.
Use Node 22.19+ and the absolute path to the checkout’s hook script. Merge this
into the existing Codex hooks JSON, using your actual path:

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node \"/absolute/path/to/Canvas/scripts/progress-hook.mjs\""
          }
        ]
      }
    ]
  }
}
```

Review and trust the exact hook in **Hooks → Codex Hooks**. Canvas does not
install or trust it automatically. Outside Canvas, the hook does nothing. It
adds context to the agent at the first tool completion after the threshold, not
during a running command or as a new turn. The prompt clock is per native turn.
Remove or disable the hook in Codex to stop prompting for checklists.
