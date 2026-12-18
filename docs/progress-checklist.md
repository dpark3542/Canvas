# Long-run progress

No hook or setup is required. Canvas opts into Codex’s native plan tool for its
chat threads, without changing the global Codex configuration. It only displays a checklist
after 90 seconds. At the first tool completion after that point, Canvas can
ask for an update in the active thread if no plan is available. It never sends a
chat message or starts another turn. A long command still running at 90
seconds does not have to stop to report progress. If Codex does not send a
checklist, Canvas keeps showing the normal live activity.

The checklist shows time on steps that Canvas observed in progress. When
one update completes several steps, Canvas shows all their names under one
checkmark. Working shows the current activity under the active step. Expand
Working or Worked to see each tool call once: first use the active step
observed at the call's start, then the completion batch for the interval
between plan updates if no active step was known. Earlier calls belong to the next observed completion boundary as shared activity.
If no reliable boundary exists, completed rows are combined as one checkmark
with shared activity; without completed rows, group the active or pending rows.
Expanded checklist activity is always nested under checklist rows, exactly once.
Canvas does not guess individual step times inside a shared batch or backfill
time before the first plan update. Separate prose boundaries remain visible. The checklist is retained in the live transcript; Codex history
does not return these notifications from disk.
