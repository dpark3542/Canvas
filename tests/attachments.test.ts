import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachmentType, openCanvasAttachment } from '../server/attachments.ts';
import { testPng } from './image.ts';

test('only opaque Canvas attachment names can open regular image files', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'canvas-attachment-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = 'c570253c-d4f1-4c46-9be7-e8ec1696f053.png';
  const path = join(dir, name);
  const bytes = Buffer.from(testPng, 'base64');
  await writeFile(path, bytes);
  for (const candidate of [path, '../' + name, 'sub/' + name, 'sub\\' + name, name + '.exe', 'custom.png']) {
    assert.equal(attachmentType(candidate), undefined);
    assert.equal(await openCanvasAttachment(dir, candidate), undefined);
  }
  const file = await openCanvasAttachment(dir, name);
  assert(file);
  try {
    assert.equal(file.contentType, 'image/png');
    assert.equal(file.size, bytes.length);
    assert.deepEqual(await file.handle.readFile(), bytes);
  } finally { await file.handle.close(); }

  if (process.platform !== 'win32') {
    const linked = '4d0b73da-d212-414c-9aaa-2a4e758b3c91.png';
    await symlink(path, join(dir, linked));
    assert.equal(await openCanvasAttachment(dir, linked), undefined);
  }
});

test('imported inline images are deduplicated and retain exact bytes', async t => {
  const { importInlineAttachment } = await import('../server/attachments.ts');
  const dir = await mkdtemp(join(tmpdir(), 'canvas-import-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const url = 'data:image/png;base64,' + testPng;
  const path = await importInlineAttachment(dir, url);
  assert(path);
  assert.equal(await importInlineAttachment(dir, url), path);
  const name = path.slice(dir.length + 1);
  assert.match(name, /^import-[0-9a-f]{64}\.png$/);
  const file = await openCanvasAttachment(dir, name);
  assert(file);
  try { assert.deepEqual(await file.handle.readFile(), Buffer.from(testPng, 'base64')); }
  finally { await file.handle.close(); }
  assert.equal(await importInlineAttachment(dir, 'https://example.test/image.png'), undefined);
  assert.equal(await importInlineAttachment(dir, 'data:image/svg+xml;base64,AAAA'), undefined);
});
