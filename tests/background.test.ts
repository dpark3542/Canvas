import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BackgroundFailure, backgroundModel, CanvasBackground } from '../server/background.ts';
import { CodexRpcError, type CodexDisconnectListener, type CodexNotification, type CodexNotificationListener, type CodexRpc } from '../server/codex.ts';

const model = (id: string, efforts: string[], more: object = {}) => ({ id, supportedReasoningEfforts: efforts.map(reasoningEffort => ({ reasoningEffort })), ...more });
const catalog = [
  model('standard', ['low', 'medium'], { isDefault: true }),
  model('fast-mini', ['medium', 'none']),
  model('hidden-nano', ['none'], { hidden: true }),
  model('image-nano', ['none'], { inputModalities: ['image'] }),
];

test('background model picks a fast available text model and its lowest supported effort', () => {
  assert.deepEqual(backgroundModel([model('speedy', ['low', 'off'])]), { model: 'speedy', effort: 'off' });
  assert.deepEqual(backgroundModel(catalog), { model: 'fast-mini', effort: 'none' });
  assert.deepEqual(backgroundModel([model('speedy', ['high', 'minimal']), model('default', ['low'], { isDefault: true })]), { model: 'speedy', effort: 'minimal' });
  assert.deepEqual(backgroundModel([model('first', ['none'], { expectedLatencyMs: 80 }), model('second', ['low'], { expectedLatencyMs: 20 })]), { model: 'second', effort: 'low' });
});

class Backend implements CodexRpc {
  calls: { method: string; params: unknown }[] = [];
  listeners = new Set<CodexNotificationListener>();
  disconnects = new Set<CodexDisconnectListener>();
  sequence = 0;
  held = false;
  async start() {}
  async close() {}
  notify() {}
  onNotice() { return () => {}; }
  onNotification(listener: CodexNotificationListener) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }
  onDisconnect(listener: CodexDisconnectListener) {
    this.disconnects.add(listener);
    return () => { this.disconnects.delete(listener); };
  }
  emit(notification: CodexNotification) {
    for (const listener of this.listeners) listener(notification);
  }
  async request<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === 'model/list') return { data: catalog } as T;
    if (method === 'config/read') return { config: { mcp_servers: { example: { enabled: true, command: 'not-run' } }, plugins: { 'example@market': { enabled: true } } } } as T;
    if (method === 'thread/start') return { thread: { id: 'background-' + ++this.sequence } } as T;
    if (method === 'turn/start') {
      const { threadId, input } = params as { threadId: string; input: { text: string }[] };
      const turnId = 'answer-' + threadId;
      if (!this.held) {
        // The unrelated main reply must not be confused with the background
        // job; the matching reply can arrive before the turn/start response.
        this.emit({ method: 'turn/completed', params: { threadId: 'main', turn: { id: turnId, status: 'completed', items: [ { type: 'agentMessage', text: '{ "wrong": true }' } ] } } });
        this.emit({ method: 'item/completed', params: { threadId, turnId, item: { id: 'output', type: 'agentMessage', text: JSON.stringify({ text: input[0].text }) } } });
        this.emit({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed', items: [] } } });
      }
      return { turn: { id: turnId, status: 'inProgress' } } as T;
    }
    return {} as T;
  }
}

const schema = { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false };

test('background text tasks are separate ephemeral calls and correlate early native completion', async () => {
  const rpc = new Backend();
  const worker = new CanvasBackground(rpc);
  try {
    assert.deepEqual(await worker.run('current Context and user quote', schema), { text: 'current Context and user quote' });
    assert.deepEqual(await worker.run('private note only', schema), { text: 'private note only' });
    const starts = rpc.calls.filter(call => call.method === 'thread/start').map(call => call.params as Record<string, unknown>);
    assert.equal(starts.length, 2);
    assert.equal(rpc.calls.filter(call => call.method === 'model/list').length, 1);
    assert(starts.every(item => item.ephemeral && item.approvalPolicy === 'never' && item.sandbox === 'read-only'));
    assert(starts.every(item => Array.isArray(item.environments) && !item.environments.length));
    assert(starts.every(item => {
      const config = item.config as { mcp_servers: Record<string, unknown>; plugins: Record<string, unknown>; features: Record<string, unknown>; web_search: string };
      assert.deepEqual(config.mcp_servers, { example: { enabled: false } });
      assert.deepEqual(config.plugins, { 'example@market': { enabled: false }, _default: { enabled: false } });
      assert.deepEqual(config.features, { apps: false, hooks: false });
      return config.web_search === 'disabled';
    }));
    const turns = rpc.calls.filter(call => call.method === 'turn/start').map(call => call.params as Record<string, unknown>);
    assert.deepEqual(turns.map(turn => turn.threadId), ['background-1', 'background-2']);
    assert(turns.every(turn => turn.model === 'fast-mini' && turn.effort === 'none' && turn.outputSchema === schema));
    assert.doesNotMatch(JSON.stringify(turns[1]), /Context and user quote/);
  } finally { worker.close(); }
});

test('cancelling a background job interrupts and releases only its ephemeral thread', async () => {
  const rpc = new Backend();
  rpc.held = true;
  const worker = new CanvasBackground(rpc);
  const stop = new AbortController();
  const result = worker.run('local test', schema, stop.signal);
  for (let retry = 0; retry < 100 && !rpc.calls.some(call => call.method === 'turn/start'); retry++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(worker.owns('background-1'), true);
  stop.abort();
  await assert.rejects(result, /cancelled/);
  assert(rpc.calls.some(call => call.method === 'turn/interrupt' && (call.params as { threadId: string }).threadId === 'background-1'));
  assert(rpc.calls.some(call => call.method === 'thread/unsubscribe' && (call.params as { threadId: string }).threadId === 'background-1'));
  assert.equal(rpc.listeners.size, 0);
  assert.equal(rpc.disconnects.size, 0);
  worker.close();
});

test('classifies a native sign-in error on turn completion without exposing its details', async () => {
  const rpc = new Backend();
  rpc.held = true;
  const worker = new CanvasBackground(rpc);
  try {
    const result = worker.run('private note', schema);
    for (let retry = 0; retry < 100 && !rpc.calls.some(call => call.method === 'turn/start'); retry++) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    rpc.emit({ method: 'turn/completed', params: { threadId: 'background-1', turn: {
      id: 'answer-background-1', status: 'failed', error: {
        message: 'Provider rejected secret details',
        codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } },
      },
    } } });
    await assert.rejects(result, error => error instanceof BackgroundFailure && error.kind === 'codex-auth' && !/secret/.test(error.message));
  } finally { worker.close(); }
});

test('model discovery timeout can be retried without restarting', async () => {
  const rpc = new Backend();
  const native = rpc.request.bind(rpc);
  let attempts = 0;
  rpc.request = <T>(method: string, params?: unknown) => {
    if (method === 'model/list' && ++attempts === 1) return Promise.reject(new CodexRpcError('Codex did not answer in time.', -32001));
    return native<T>(method, params);
  };
  const worker = new CanvasBackground(rpc);
  try {
    await assert.rejects(worker.run('private note', schema), error => error instanceof BackgroundFailure && error.kind === 'timed-out');
    assert.deepEqual(await worker.run('private note', schema), { text: 'private note' });
    assert.equal(attempts, 2);
  } finally { worker.close(); }
});

test('a rejected background model falls back once and is skipped by subsequent notes', async () => {
  const rpc = new Backend();
  const native = rpc.request.bind(rpc);
  rpc.request = async <T>(method: string, params?: unknown) => {
    const turn = params as { threadId: string; model: string };
    if (method !== 'turn/start' || turn.model !== 'fast-mini') return native<T>(method, params);
    rpc.calls.push({ method, params });
    const id = 'answer-' + turn.threadId;
    rpc.emit({ method: 'turn/completed', params: { threadId: turn.threadId, turn: {
      id, status: 'failed', error: { codexErrorInfo: 'modelNotFound' },
    } } });
    return { turn: { id, status: 'inProgress' } } as T;
  };
  const worker = new CanvasBackground(rpc);
  try {
    assert.deepEqual(await worker.run('private note', schema), { text: 'private note' });
    assert.deepEqual(await worker.run('another note', schema), { text: 'another note' });
    const turns = rpc.calls.filter(call => call.method === 'turn/start').map(call => call.params as { model: string });
    assert.deepEqual(turns.map(turn => turn.model), ['fast-mini', 'standard', 'standard']);
    assert.equal(rpc.calls.filter(call => call.method === 'model/list').length, 1);
  } finally { worker.close(); }
});

test('background fallback stops after two explicit model rejections', async () => {
  const rpc = new Backend();
  const native = rpc.request.bind(rpc);
  rpc.request = async <T>(method: string, params?: unknown) => {
    if (method === 'model/list') return { data: [...catalog, model('third', ['high'])] } as T;
    if (method !== 'turn/start') return native<T>(method, params);
    rpc.calls.push({ method, params });
    throw new CodexRpcError('private details', -32602, { codexErrorInfo: 'modelNotFound' });
  };
  const worker = new CanvasBackground(rpc);
  try {
    await assert.rejects(worker.run('private note', schema), error =>
      error instanceof BackgroundFailure && error.kind === 'unavailable' && !error.message.includes('private details'));
    assert.equal(rpc.calls.filter(call => call.method === 'turn/start').length, 2);
  } finally { worker.close(); }
});

test('startup probe can skip multiple unusable results and keeps one working model', async () => {
  const rpc = new Backend();
  const native = rpc.request.bind(rpc);
  const models = ['test-nano', 'test-mini', 'test-regular'];
  rpc.request = async <T>(method: string, params?: unknown) => {
    if (method === 'model/list') return { data: models.map(id => model(id, ['low'])) } as T;
    const turn = params as { threadId: string; model: string; input: { text: string }[] };
    if (method !== 'turn/start' || !turn.input[0].text.includes('connection check')) return native<T>(method, params);
    rpc.calls.push({ method, params });
    const id = 'answer-' + turn.threadId;
    if (turn.model === models[0]) return { turn: { id, status: 'failed' } } as T;
    const text = turn.model === models[1] ? '{"ready":false}' : '{"ready":true}';
    return { turn: { id, status: 'completed', items: [{ type: 'agentMessage', text }] } } as T;
  };
  const worker = new CanvasBackground(rpc);
  try {
    await Promise.all([worker.warmup(), worker.warmup()]);
    await worker.warmup();
    assert.deepEqual(await worker.run('private note', schema), { text: 'private note' });
    const turns = rpc.calls.filter(call => call.method === 'turn/start').map(call => call.params as { model: string });
    assert.deepEqual(turns.map(turn => turn.model), [...models, models[2]]);
  } finally { worker.close(); }
});


test('review sends no conversation data if Codex cannot attest to the empty environment', async () => {
  const rpc = new Backend();
  const worker = new CanvasBackground(rpc);
  try {
    await assert.rejects(worker.runReview('private review evidence', schema,
      { id: 'standard', provider: 'openai', effort: 'high' }, new AbortController().signal));
    assert(!rpc.calls.some(call => call.method === 'turn/start'));
    assert(!JSON.stringify(rpc.calls).includes('private review evidence'));
  } finally { worker.close(); }
});
