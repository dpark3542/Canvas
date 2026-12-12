// Optional Codex PostToolUse hook. No workspace reads or network calls.
import { mkdirSync, readFileSync } from 'node:fs';
import process from 'node:process';
import { checkpointPath } from '../server/progress.ts';
import { progressDelayMs, progressInstruction } from '../progress.ts';

try {
  const directory = process.env.CANVAS_PROGRESS_CHECKPOINTS;
  if (directory) {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    if (input.hook_event_name === 'PostToolUse' && typeof input.session_id === 'string' && typeof input.turn_id === 'string') {
      const path = checkpointPath(directory, input.session_id, input.turn_id);
      const started = Number(readFileSync(path, 'utf8'));
      if (started > 0 && Date.now() - started >= progressDelayMs) {
        // Atomic, so parallel tools still yield one request.
        mkdirSync(path + '.asked');
        console.log(JSON.stringify({ hookSpecificOutput: {
          hookEventName: 'PostToolUse',
          additionalContext: progressInstruction,
        } }));
      }
    }
  }
} catch {
  // Missing checkpoint, already asked, or unavailable state: continue normally.
}
