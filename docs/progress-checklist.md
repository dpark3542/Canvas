# Long-run progress

No hook or setup is required. Canvas opts into Codex’s native plan tool for its
chat threads, without changing the global Codex configuration. It only displays a checklist
after 90 seconds. At the first tool completion after that point, Canvas can
ask for an update in the active thread if no plan is available. It never sends a
chat message or starts another turn. A long command still running at 90
seconds does not have to stop to report progress. If Codex does not send a
checklist, Canvas keeps showing the normal live activity.

The checklist shows time on steps that Canvas observed in progress. Working
shows the current activity under the active step. Expand Working or Worked to
see tool calls grouped by the active step when they started. Activity without
a matching step remains separate. The checklist is retained in the live
transcript; Codex history does not return these notifications from disk.
