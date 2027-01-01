import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('undo restores archived chats in reverse order across restarts', async () => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const launch = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  let app = await launch();
  try {
    const first = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const second = seedHistory(fixture.codex, fixture.cwd, 1).path;
    await app.agent.archiveChat(first);
    await app.agent.archiveChat(second);
    await app.close();
    app = await launch();
    await app.agent.undoArchiveChat();
    assert.deepEqual(app.metadata.get().archivedSessions, [first]);
    assert.ok((await app.sessions.list()).some(item => item.path === second));
    await app.agent.undoArchiveChat();
    assert.deepEqual(app.metadata.get().archivedSessions, []);
    assert.ok((await app.sessions.list()).some(item => item.path === first));
    assert.equal(fixture.requests.some(request => request.method === 'thread/archive' || request.method === 'thread/delete'), false);
  } finally { await app.close(); await fixture.close(); }
});
