import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseProgress } from '../progress.ts';
import { checkpointPath } from '../server/progress.ts';

test('progress hook asks once at a long Canvas tool checkpoint, never before', () => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-progress-test-'));
  try {
    const checkpoint = checkpointPath(root, 'session', 'turn');
    const input = { session_id: 'session', turn_id: 'turn', hook_event_name: 'PostToolUse' };
    const invoke = (event = input) => {
      const result = spawnSync(process.execPath, ['scripts/progress-hook.mjs'], {
        env: { ...process.env, CANVAS_PROGRESS_CHECKPOINTS: root }, input: JSON.stringify(event), encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    assert.equal(invoke(), '');
    writeFileSync(checkpoint, String(Date.now()));
    assert.equal(invoke(), '');
    writeFileSync(checkpoint, String(Date.now() - 100_000));
    assert.equal(invoke({ ...input, turn_id: 'other' }), '');
    assert.equal(invoke({ ...input, hook_event_name: 'PreToolUse' }), '');
    assert.match(JSON.parse(invoke()).hookSpecificOutput.additionalContext, /update_plan/);
    assert.equal(invoke(), '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('only structured native statuses and bounded labels are accepted', () => {
  assert.deepEqual(parseProgress([{ step: ' Test ', status: 'inProgress' }]), [{ step: 'Test', status: 'inProgress' }]);
  assert.equal(parseProgress([{ step: 'Test', status: 'in_progress' }]), undefined);
  assert.equal(parseProgress([{ step: ' ', status: 'pending' }]), undefined);
  assert.equal(parseProgress([{ step: 'x'.repeat(301), status: 'pending' }]), undefined);
  assert.deepEqual(parseProgress([]), []);
});
