import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { EventStream, SSE_QUEUE_BYTES } from '../server/event-stream.ts';

class FakeResponse extends EventEmitter {
  writes: string[] = [];
  destroyed = false;
  writableEnded = false;
  blocked = false;
  write(record: string) { this.writes.push(record); return !this.blocked; }
  destroy() { this.destroyed = true; this.emit('close'); }
  end() { this.writableEnded = true; this.emit('close'); }
}
const writer = (response: FakeResponse) => new EventStream(response as unknown as ServerResponse);

test('large snapshot backpressure preserves later events in order without disconnecting', () => {
  const response = new FakeResponse();
  const stream = writer(response);
  const snapshot = 'x'.repeat(10 * 1024 * 1024);
  response.blocked = true;
  stream.send(snapshot);
  stream.send('sessions');
  stream.send('metadata');
  stream.heartbeat();
  assert.deepEqual(response.writes, [snapshot]);
  assert.equal(response.destroyed, false);
  response.blocked = false;
  response.emit('drain');
  stream.heartbeat();
  assert.deepEqual(response.writes, [snapshot, 'sessions', 'metadata', 'event: heartbeat\ndata: null\n\n']);
  stream.end();
});

test('a stalled client cannot exceed the bounded pending record queue', () => {
  const response = new FakeResponse();
  const stream = writer(response);
  response.blocked = true;
  stream.send('first');
  const block = 'x'.repeat(1024 * 1024);
  for (let size = 0; size < SSE_QUEUE_BYTES; size += block.length) stream.send(block);
  assert.equal(response.destroyed, false);
  stream.send('overflow');
  assert.equal(response.destroyed, true);
  assert.deepEqual(response.writes, ['first']);
});
