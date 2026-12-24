# Long-run progress

No hook or setup is required. Canvas opts into Codex’s native plan tool for its
chat threads, without changing the global Codex configuration. It only displays a checklist
after 90 seconds. At the first tool completion after that point, Canvas can
ask for an update in the active thread if no plan is available. It never sends a
chat message or starts another turn. A long command still running at 90
seconds does not have to stop to report progress. If Codex does not send a
checklist, Canvas keeps showing the normal live activity.

The server converts every native replacement snapshot into a canonical plan:
completed groups, at most one active group, and pending rows. All names
remain visible. Several simultaneously active steps share one status and
one observed clock, not guessed individual times. Completion batches share
one checkmark and a measured elapsed window from the previous observation
(or the observed turn start for the first report). A singleton with recorded
active intervals uses its exact active time; otherwise its observed completion
window is used. Merged historical groups measure the union of their windows,
not a sum of overlapping intervals. The raw native plan remains available in the transcript.

The conversation model, before React renders anything, partitions every
tool call exactly once and produces the live preview slot. The preview
belongs only to the active group, never to a completed row. While a plan
has no active step, ongoing work has an explicitly unassigned active slot
rather than falsely marking a completed or pending step as active. A running
call follows the active group if the plan changes during the call; completed
historical calls retain their observed attribution.
Earlier calls use the next recorded completion boundary as shared activity.
Without a reliable boundary, completed rows combine into a shared checkmark;
without completed rows group the active or pending labels. No tool call is
dropped, no individual timing is inferred from a shared group, and no prose
boundary is removed. Native persisted history does not return old plan
notifications; the live transcript retains them.
