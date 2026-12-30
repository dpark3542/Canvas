import type { ServerResponse } from 'node:http';

// Node's high-water mark is a signal to wait for drain, not a maximum event size.
// Bound queued records and stalled streams independently of the in-flight record.
export const SSE_QUEUE_BYTES = 64 * 1024 * 1024;
export const SSE_STALL_MS = 45_000;

export class EventStream {
  private pending: { record: string; bytes: number }[] = [];
  private bytes = 0;
  private blocked = false;
  private stall?: ReturnType<typeof setTimeout>;
  private closed = false;

  private readonly response: ServerResponse;
  constructor(response: ServerResponse) {
    this.response = response;
    response.on('drain', this.drain);
    response.once('close', this.cleanup);
  }

  send(record: string) {
    if (this.closed || this.response.destroyed || this.response.writableEnded) return;
    if (!this.blocked) {
      this.write(record);
      return;
    }
    const bytes = Buffer.byteLength(record);
    if (this.bytes + bytes > SSE_QUEUE_BYTES) {
      this.response.destroy();
      this.cleanup();
      return;
    }
    this.pending.push({ record, bytes });
    this.bytes += bytes;
  }

  heartbeat() {
    // A heartbeat cannot overtake an incomplete event; don't accumulate them.
    if (!this.blocked) this.send('event: heartbeat\ndata: null\n\n');
  }

  private write(record: string) {
    if (this.response.write(record)) return;
    this.blocked = true;
    this.stall = setTimeout(() => {
      this.response.destroy();
      this.cleanup();
    }, SSE_STALL_MS);
    this.stall.unref();
  }

  private drain = () => {
    clearTimeout(this.stall);
    this.blocked = false;
    while (!this.closed && !this.blocked && this.pending.length) {
      const next = this.pending.shift()!;
      this.bytes -= next.bytes;
      this.write(next.record);
    }
  };

  private cleanup = () => {
    this.closed = true;
    clearTimeout(this.stall);
    this.pending = [];
    this.bytes = 0;
    this.response.off('drain', this.drain);
  };

  end() {
    this.cleanup();
    this.response.end();
  }
}
