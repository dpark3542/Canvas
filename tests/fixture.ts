import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { SessionManager, type ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

export const richText = `## A small, native interface

Select a word in this sentence. Expand it, then shrink back.

- Native Pi sessions
- Streaming responses

\`\`\`typescript
const canvas: string = "hello";
console.log(canvas);
\`\`\`

Inline math: $E = mc^2$.

Alternate inline math: \\(a^2 + b^2 = c^2\\).

$$
\\int_0^1 x^2\\,dx = \\frac{1}{3}
$$

\\[
\\sum_{i=1}^n i = \\frac{n(n+1)}{2}
\\]

\`\`\`mermaid
flowchart LR
  Prompt --> Pi --> Canvas
\`\`\`

<script>window.canvasInjected = true</script>
`;

// Seed an inactive native session through Pi's storage API, never a second transcript store.
export function seedReasoningLayout(cwd: string) {
  const manager = SessionManager.create(cwd);
  manager.appendModelChange('canvas-test', 'fixture');
  manager.appendThinkingLevelChange('low');
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, total: 2 } };
  const assistant = { role: 'assistant' as const, api: 'openai-completions' as const, provider: 'canvas-test', model: 'fixture', usage };
  const timestamp = Date.now() - 1_000;
  manager.appendMessage({ role: 'user', content: 'Show the reasoning layout.', timestamp });
  manager.appendMessage({ ...assistant, timestamp: timestamp + 1, stopReason: 'toolUse', content: [
    { type: 'thinking', thinking: '**Running 100k tests**' },
    { type: 'toolCall', id: 'layout-command', name: 'bash', arguments: { command: 'c++ -O3 -std=c++17 /tmp/incidence_random20.cpp -o /tmp/incidence_random20' } },
  ] });
  manager.appendMessage({ role: 'toolResult', timestamp: timestamp + 2, toolCallId: 'layout-command', toolName: 'bash', content: [{ type: 'text', text: 'native-tool-result' }], details: {}, isError: false, durationMs: 600 });
  manager.appendMessage({ ...assistant, timestamp: timestamp + 3, stopReason: 'stop', content: [
    { type: 'thinking', thinking: '**Checking candidate graph structure**\n\n**Generating clustered O graphs**\n\n**Assigning label pairs**\n\n**Checking cluster connectors**\n\n**Checking order-19 candidates**\n\n**Building order-19 enumerator**\n\n**Testing cut-preserving edge greedy**' },
  ] });
  manager.appendSessionInfo('Reasoning layout');
  return { path: manager.getSessionFile()! };
}

export function seedHistory(cwd: string, turns = 80) {
  const manager = SessionManager.create(cwd);
  manager.appendModelChange('canvas-test', 'fixture');
  manager.appendThinkingLevelChange('low');
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  const start = Date.now() - turns * 1000;
  for (let i = 0; i < turns; i++) {
    const timestamp = start + i * 1000;
    manager.appendMessage({ role: 'user', content: `History prompt ${i}`, timestamp });
    const assistant = { role: 'assistant' as const, api: 'openai-completions' as const, provider: 'canvas-test', model: 'fixture', usage };
    manager.appendMessage({ ...assistant, timestamp: timestamp + 1, stopReason: 'toolUse', content: [
      { type: 'thinking', thinking: `Hidden reasoning ${i}.\n\n` + 'This stays unrendered until expanded. '.repeat(60) },
      { type: 'toolCall', id: `history-read-${i}`, name: 'read', arguments: { path: `history-${i}.txt` } },
    ] });
    manager.appendMessage({ role: 'toolResult', timestamp: timestamp + 2, toolCallId: `history-read-${i}`, toolName: 'read',
      content: [{ type: 'text', text: `History tool output ${i}` }], details: { history: i }, isError: false });
    manager.appendMessage({ ...assistant, timestamp: timestamp + 3, stopReason: 'stop', content: [
      { type: 'text', text: `## History reply ${i}\n\nSaved reply number ${i}. Older messages load on demand without moving this text.` +
        (i === turns - 20 ? '\n\n```mermaid\nflowchart TD\n  Older --> Messages --> Stay --> Anchored\n```' : '') },
    ] });
  }
  manager.appendSessionInfo('Long native history');
  return { path: manager.getSessionFile()!, id: manager.getSessionId(), count: turns * 3 };
}

// This is a local OpenAI-compatible test endpoint, not a replacement Pi agent.
// All sessions, tools, deltas and aborts still go through the actual Pi CLI.
export async function createFixture() {
  await mkdir(resolve('.cache'), { recursive: true });
  const root = await mkdtemp(resolve('.cache/test-'));
  const agentDir = join(root, 'agent');
  const cwd = join(root, 'workspace');
  const otherCwd = join(root, 'other-workspace');
  for (const path of [agentDir, cwd, otherCwd]) await mkdir(path, { recursive: true });
  await writeFile(join(cwd, 'hello.txt'), 'native-tool-result\n');
  await writeFile(join(cwd, 'guide.md'), '# Native tool activity\n');
  await writeFile(join(otherCwd, 'hello.txt'), 'other-workspace-result\n');
  const timers = new Set<ReturnType<typeof setInterval>>();
  const toolGates = new Set<string>();
  const thinkingReleases = new Set<() => void>();
  const thinkingUpdates = new Set<(text: string) => void>();
  const requests: Record<string, unknown>[] = [];
  let calls = 0;
  const customTools: ToolDefinition[] = [
    {
      name: 'fixture_nested', label: 'Nested fixture', description: 'Exercise native nested parallel tools', parameters: Type.Object({}),
      reachesTools: () => 'all',
      async execute(_id, _args, _signal, _onUpdate, ctx) {
        const results = await Promise.all([ctx.executeTool('read', { path: 'hello.txt' }), ctx.executeTool('read', { path: 'missing-native-fixture.txt' })]);
        return { content: [{ type: 'text', text: 'Nested tools finished.' }], details: { outcomes: results.map(result => result.isError ? 'error' : 'ok') } };
      },
    },
    {
      name: 'fixture_wait', label: 'Fixture command', description: 'Wait for the browser fixture to release a command',
      parameters: Type.Object({ gate: Type.String(), command: Type.String() }),
      async execute(_id, args, signal, onUpdate, ctx) {
        const { gate } = args as { gate: string };
        const lines = ['starting checks', 'reading configuration', 'running tests', 'waiting for release'];
        const result = () => ({ content: [{ type: 'text' as const, text: lines.join('\n') }], details: {} });
        onUpdate?.(result());
        while (!existsSync(join(ctx.cwd, gate))) {
          if (signal?.aborted) throw new Error('aborted');
          await new Promise(done => setTimeout(done, 50));
        }
        lines.push('checks passed');
        return result();
      },
    },
  ];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    requests.push(body);
    const messages = body.messages as { role: string; content?: unknown }[];
    const user = messages.findLast(m => m.role === 'user');
    const prompt = typeof user?.content === 'string' ? user.content : JSON.stringify(user?.content);
    const call = ++calls;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta: unknown, finish: string | null = null) => res.write(`data: ${JSON.stringify({
      id: `fixture-${call}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: 'fixture',
      choices: [{ index: 0, delta, finish_reason: finish }],
    })}\n\n`);
    const finish = (reason = 'stop') => { send({}, reason); res.end('data: [DONE]\n\n'); };
    send({ role: 'assistant' });
    if (prompt.includes('thinking-live')) {
      send({ reasoning_content: 'The latest thought is visible while I am working. ' });
      const update = (text: string) => send({ reasoning_content: text });
      const release = () => { thinkingReleases.delete(release); thinkingUpdates.delete(update); send({ content: 'Finished thinking.' }); finish(); };
      thinkingReleases.add(release); thinkingUpdates.add(update);
      res.on('close', () => { thinkingReleases.delete(release); thinkingUpdates.delete(update); });
      return;
    }
    if (prompt.includes('interleaved-actions')) {
      const completedTools = messages.filter(message => message.role === 'tool').length;
      if (completedTools === 0) {
        send({ tool_calls: [{ index: 0, id: 'interleaved-' + call + '-first', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'hello.txt' }) } }] });
        finish('tool_calls'); return;
      }
      if (completedTools === 1) {
        send({ content: 'Text A stays between the two action batches.' });
        send({ tool_calls: [{ index: 0, id: 'interleaved-' + call + '-second', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'guide.md' }) } }] });
        finish('tool_calls'); return;
      }
      send({ content: 'Text B follows the second action batch.' }); finish(); return;
    }
    if (/activity-tools|activity-abort|nested-tools/.test(prompt) && messages.at(-1)?.role !== 'tool') {
      const tools: { name: string; args: unknown }[] = [];
      if (prompt.includes('nested-tools')) tools.push({ name: 'fixture_nested', args: {} });
      else {
        if (prompt.includes('activity-tools')) for (const path of ['hello.txt', 'guide.md', 'missing-native-fixture.txt']) tools.push({ name: 'read', args: { path } });
        const gate = `.release-tool-${call}`;
        toolGates.add(join(cwd, gate));
        tools.push({ name: 'fixture_wait', args: { gate, command: 'fixture activity command' } });
      }
      send({ reasoning_content: 'Inspecting files and checking the project. ' });
      send({ tool_calls: tools.map((tool, index) => ({ index, id: `activity-${call}-${index}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } })) });
      finish('tool_calls'); return;
    }
    if (prompt.includes('use-tool') && messages.at(-1)?.role !== 'tool') {
      send({ tool_calls: [{ index: 0, id: 'read-fixture', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'hello.txt' }) } }] });
      finish('tool_calls');
      return;
    }
    const output = prompt.includes('rich') ? richText : prompt.includes('slow') ? 'streaming '.repeat(300) : 'Canvas ready. ';
    send({ reasoning_content: 'Checking the local session. ' });
    let position = 0;
    const timer = setInterval(() => {
      if (position >= output.length) {
        clearInterval(timer); timers.delete(timer); finish(); return;
      }
      send({ content: output.slice(position, position + 16) });
      position += 16;
    }, prompt.includes('slow') ? 35 : 4);
    timers.add(timer);
    res.on('close', () => { clearInterval(timer); timers.delete(timer); });
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  await writeFile(join(agentDir, 'models.json'), JSON.stringify({ providers: { 'canvas-test': {
    baseUrl: `http://127.0.0.1:${port}/v1`, api: 'openai-completions', apiKey: 'local-fixture',
    models: [
      { id: 'fixture', name: 'Local test model', reasoning: true, input: ['text', 'image'], contextWindow: 100000, maxTokens: 4096, headers: { 'X-Fixture-Secret': 'should-not-cross-HTTP' } },
      { id: 'fixture-text', name: 'Text-only test model', reasoning: true, input: ['text'], contextWindow: 100000, maxTokens: 4096 },
    ],
  } } }));
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify({
    defaultProvider: 'canvas-test', defaultModel: 'fixture', defaultThinkingLevel: 'low', enableAnalytics: false,
    compaction: { enabled: false },
  }));
  return {
    root, agentDir, cwd, otherCwd, requests, customTools, extendThought(text: string) { for (const update of thinkingUpdates) update(text); }, releaseThoughts() { for (const release of [...thinkingReleases]) release(); }, env: { PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1' },
    async releaseTools() { await Promise.all([...toolGates].map(path => writeFile(path, 'released'))); toolGates.clear(); },
    async close() {
      for (const timer of timers) clearInterval(timer);
      server.closeAllConnections();
      await new Promise<void>(done => server.close(() => done()));
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}
