import { numericIdentifierExample } from './selection-examples.ts';
import { mixedQuotedSearch } from './shell-quoting-fixture.ts';
import type { GoalStatus, ThreadGoal } from '../goals.ts';
import { randomUUID } from 'node:crypto';
import type { CodexExitToolHandler, CodexDisconnectListener, CodexNotification, CodexNotificationListener, CodexNoticeListener, CodexRpc } from '../server/codex.ts';

type Item = Record<string, unknown> & { id: string; type: string; startedAtMs?: number; completedAtMs?: number };
type Turn = { id: string; items: Item[]; status: 'completed' | 'interrupted' | 'failed' | 'inProgress'; startedAt: number; completedAt?: number; error?: unknown; model?: string; reasoningEffort?: string };
type Queued = { id: string; input: unknown[]; clientUserMessageId: string };
type Thread = {
  id: string; cwd: string; name: string | null; model: string; modelProvider: string; reasoningEffort: string;
  createdAt: number; updatedAt: number; recencyAt: number; archived?: boolean; status: { type: 'idle' | 'active' | 'systemError' }; turns: Turn[]; queue: Queued[]; forkedFromId: string | null;
};
type Held = { thread: Thread; turn: Turn; agent?: Item };

function copy<T>(value: T): T { return structuredClone(value); }
function record(value: unknown): Record<string, unknown> { return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}; }
function inputText(input: unknown[]) {
  return input.map(value => {
    const item = record(value);
    return item.type === 'text' && typeof item.text === 'string' ? item.text : '';
  }).join('\n');
}

// Native tool fixtures also retain the exact command for raw-view checks.
export const pythonHeredocSource = "import json,urllib.request,sqlite3,datetime\nbase='https://codeforces.com/api/'\ndef get(q):\n    with urllib.request.urlopen(base+q) as response: return json.load(response)";
const pythonHeredocPayload = "python3 - <<'PY'\n" + pythonHeredocSource + "\nPY\n\n";
export const pythonHeredocCommand = "/bin/zsh -lc '" + pythonHeredocPayload.replaceAll("'", "'\"'\"'") + "'";
export const partialPythonHeredocCommand = "python3 - <<'PY' import json,urllib.request,sqlite3,datetime base='https://codeforces.com/api/' def get(q): with urllib.re";

/** In-process app-server double. It emits the same JSON-RPC notification names Canvas consumes. */
export class FakeCodex implements CodexRpc {
  private readonly notifications = new Set<CodexNotificationListener>();
  private readonly notices = new Set<CodexNoticeListener>();
  private readonly disconnects = new Set<CodexDisconnectListener>();
  private readonly threads = new Map<string, Thread>();
  private readonly goals = new Map<string, ThreadGoal>();
  private readonly planEnabled = new Set<string>();
  private readonly incrementalSummaries = new Set<string>();
  private readonly stepModelSwitching = new Set<string>();
  private readonly held = new Map<string, Held>();
  private readonly detached = new Set<string>();
  private readonly releaseRequested = new Set<string>();
  readonly requests: Array<{ method: string; params: unknown }> = [];
  readonly steeredSettings: Array<{ model?: string; effort?: string }> = [];
  rejectTurnSettings = false;
  private readonly turnSettings = new Map<string, { model?: string; effort?: string }>();
  mcpServerStatuses: unknown[] = [];
  omitEmptyThreadsFromList = false;
  readonly backgroundRequests: Array<{ method: string; params: unknown }> = [];
  readonly configuredInstructions = new Map<string, string>();
  readonly rootPromptInjections: Array<{ threadId: string; items: unknown[] }> = [];
  readonly progressInjections: string[] = [];
  readonly folderPromptInjections: Array<{ threadId: string; items: unknown[] }> = [];
  readonly otherInjections: Array<{ threadId: string; items: unknown[] }> = [];
  private ephemeralThreads = new Set<string>();
  backgroundTransform?: (input: Record<string, unknown>) => unknown | Promise<unknown>;

  compact(threadId: string) {
    this.emit('thread/compacted', { threadId });
  }
  rejectFullThreadRead = false;
  normalizeActiveHistoryAsInterrupted = false;
  omitHistoryItemTimes = false;
  ignoreForkSettings = false;
  interruptDelayMs = 0;
  rejectBackgroundTermination = false;
  queueHandoff = (resume: () => void) => { setTimeout(resume, 0); };
  updateTimestampOnResume = false;
  config: Record<string, unknown> = {};
  private sequence = 0;
  private started = false;

  async start() { this.started = true; }
  notify(_method: string, _params: unknown = {}) { /* Tests never need client-to-server notifications. */ }
  onNotification(listener: CodexNotificationListener) { this.notifications.add(listener); return () => this.notifications.delete(listener); }
  onNotice(listener: CodexNoticeListener) { this.notices.add(listener); return () => this.notices.delete(listener); }
  onDisconnect(listener: CodexDisconnectListener) { this.disconnects.add(listener); return () => this.disconnects.delete(listener); }
  private emit(method: string, params: Record<string, unknown>) {
    for (const listener of this.notifications) listener({ method, params });
  }
  private exitToolHandler?: CodexExitToolHandler;
  private readonly terminals = new Map<string, { threadId: string; turnId: string; item: Item }>();
  onExitTool(handler: CodexExitToolHandler) { this.exitToolHandler = handler; return () => { this.exitToolHandler = undefined; }; }
  startTerminal(threadId: string, processId: string, command = 'fixture command') {
    const thread = this.requireThread({ threadId }), turn = thread.turns.at(-1);
    if (!turn || turn.status !== 'inProgress') throw new Error('Fixture needs an active turn.');
    const item: Item = { type: 'commandExecution', id: this.id('command'), processId, status: 'inProgress', command, cwd: thread.cwd };
    turn.items.push(item);
    this.terminals.set(processId, { threadId, turnId: turn.id, item });
    this.emit('item/started', { threadId, turnId: turn.id, item: copy(item) });
    return turn.id;
  }
  terminalOutput(processId: string, delta: string) {
    const own = this.terminals.get(processId);
    if (!own) throw new Error('Fixture needs a background process.');
    this.emit('item/commandExecution/outputDelta', { threadId: own.threadId, turnId: own.turnId, itemId: own.item.id, delta });
  }
  registerTerminal(threadId: string, turnId: string, processId: string | number) {
    return this.exitToolHandler?.({ threadId, turnId, tool: 'notify_agent_on_exit', arguments: { session_id: processId } });
  }
  finishTerminal(processId: string, duplicate = false, exitCode = 0) {
    const own = this.terminals.get(processId);
    if (!own) throw new Error('Fixture needs a background process.');
    Object.assign(own.item, { status: exitCode ? 'failed' : 'completed', exitCode, aggregatedOutput: 'fixture command finished' });
    const event = { threadId: own.threadId, turnId: own.turnId, item: copy(own.item) };
    this.emit('item/completed', event);
    if (duplicate) this.emit('item/completed', event);
  }
  private id(prefix: string) { this.sequence++; return `${prefix}-${this.sequence}-${randomUUID().slice(0, 8)}`; }
  private now() { return Date.now(); }
  private response(thread: Thread, excludeTurns = false) {
    return { thread: this.publicThread(thread, excludeTurns), model: thread.model, modelProvider: thread.modelProvider, reasoningEffort: thread.reasoningEffort };
  }
  private publicThread(thread: Thread, excludeTurns = false) {
    const first = thread.turns.flatMap(turn => turn.items).find(item => item.type === 'userMessage');
    return {
      id: thread.id, cwd: thread.cwd, name: thread.name, model: thread.model, modelProvider: thread.modelProvider, reasoningEffort: thread.reasoningEffort,
      createdAt: thread.createdAt / 1000, updatedAt: thread.updatedAt / 1000, recencyAt: thread.recencyAt / 1000, status: copy(thread.status),
      preview: first ? inputText(Array.isArray(first.content) ? first.content : []) : '', forkedFromId: thread.forkedFromId, turns: excludeTurns ? [] : copy(thread.turns),
      sessionId: thread.id, path: null, ephemeral: false,
    };
  }
  private requireThread(params: Record<string, unknown>) {
    const id = typeof params.threadId === 'string' ? params.threadId : '';
    const thread = this.threads.get(id);
    if (!thread) throw new Error(`Unknown test thread ${id}`);
    return thread;
  }

  async request<T = unknown>(method: string, raw: unknown = {}): Promise<T> {
    const params = record(raw);
    if (method === 'mcpServerStatus/list') {
      this.requests.push({ method, params: copy(params) });
      return { data: copy(this.mcpServerStatuses), nextCursor: null } as T;
    }
    if (method === 'thread/start' && params.ephemeral === true) {
      const id = this.id('ephemeral');
      this.ephemeralThreads.add(id);
      this.backgroundRequests.push({ method, params: copy(params) });
      return { thread: { id, environments: copy(params.environments) } } as T;
    }
    if (typeof params.threadId === 'string' && this.ephemeralThreads.has(params.threadId)) {
      this.backgroundRequests.push({ method, params: copy(params) });
      if (method === 'turn/start') {
        const source = inputText(Array.isArray(params.input) ? params.input : []);
        const data = record(JSON.parse(source.split('\n\n').at(-1)!));
        const answer = this.backgroundTransform ? await this.backgroundTransform(data) :
          { text: data.note };
        return { turn: { id: this.id('background-turn'), status: 'completed', items: [{ type: 'agentMessage', id: this.id('background-item'), text: JSON.stringify(answer) }] } } as T;
      }
      if (method === 'thread/unsubscribe') this.ephemeralThreads.delete(params.threadId);
      return {} as T;
    }
    if (method === 'thread/inject_items') {
      const thread = this.requireThread(params);
      const items = copy(Array.isArray(params.items) ? params.items : []);
      const contents = JSON.stringify(items);
      if (contents.includes('Canvas progress checkpoint for this turn only.')) {
        this.progressInjections.push(thread.id);
        const held = this.held.get(thread.id);
        if (held && this.planEnabled.has(thread.id)) this.emit('turn/plan/updated', { threadId: thread.id, turnId: held.turn.id, plan: [
          { step: 'Reproduce the session reorder bug', status: 'completed' },
          { step: 'Fix drag activation', status: 'completed' },
          { step: 'Run browser tests', status: 'completed' },
          { step: 'Review the diff', status: 'inProgress' },
        ] });
        return {} as T;
      }
      (contents.includes('Session guidance.') ? this.rootPromptInjections : contents.includes('Canvas folder start prompts (user-level instructions).') ? this.folderPromptInjections : this.otherInjections).push({ threadId: thread.id, items });
      return {} as T;
    }
    this.requests.push({ method, params: copy(params) });
    switch (method) {
      case 'config/read': return { config: copy(this.config) } as T;
      case 'model/list': return {
        data: [
          { id: 'fixture', model: 'fixture', displayName: 'Fixture', inputModalities: ['text', 'image'], supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }, { reasoningEffort: 'high' }], defaultReasoningEffort: 'medium', isDefault: true },
          { id: 'fixture-text', model: 'fixture-text', displayName: 'Fixture text', inputModalities: ['text'], supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'medium' }], defaultReasoningEffort: 'medium', isDefault: false },
        ], nextCursor: null,
      } as T;
      case 'account/rateLimits/read': return { rateLimits: { primary: { usedPercent: 12.5, resetsAt: (this.now() + 3_600_000) / 1000 }, secondary: { usedPercent: 48.2, resetsAt: (this.now() + 3 * 86_400_000) / 1000 } }, rateLimitResetCredits: { availableCount: 0, credits: [] } } as T;
      case 'thread/start': {
        const cwd = typeof params.cwd === 'string' ? params.cwd : process.cwd();
        const now = this.now();
        const config = { ...this.config, ...record(params.config) };
        const model = params.model ?? config.model, provider = params.modelProvider ?? config.model_provider;
        const thread: Thread = { id: this.id('thread'), cwd, name: null, model: typeof model === 'string' ? model : 'fixture',
          modelProvider: typeof provider === 'string' ? provider : 'openai',
          reasoningEffort: typeof config.model_reasoning_effort === 'string' ? config.model_reasoning_effort : 'medium', createdAt: now, updatedAt: now, recencyAt: now, status: { type: 'idle' }, turns: [], queue: [], forkedFromId: null };
        this.threads.set(thread.id, thread);
        if (typeof params.developerInstructions === 'string') this.configuredInstructions.set(thread.id, params.developerInstructions);
        if (config['tools.update_plan.enabled'] === true) this.planEnabled.add(thread.id);
        if (config['features.concurrent_reasoning_summaries'] === false) this.incrementalSummaries.add(thread.id);
        if (config['features.step_model_switching'] === true) this.stepModelSwitching.add(thread.id);
        this.emit('thread/started', { thread: this.publicThread(thread) });
        return this.response(thread) as T;
      }
      case 'thread/loaded/list': return { data: [...this.threads.keys(), ...this.ephemeralThreads], nextCursor: null } as T;
      case 'thread/list': {
        const cwd = params.cwd;
        const filter = Array.isArray(cwd) ? new Set(cwd.filter((value): value is string => typeof value === 'string')) : typeof cwd === 'string' ? new Set([cwd]) : undefined;
        const data = [...this.threads.values()].filter(thread => !!thread.archived === (params.archived === true) && (!filter || filter.has(thread.cwd)) && (!this.omitEmptyThreadsFromList || thread.turns.length > 0)).sort((a, b) => b.recencyAt - a.recencyAt).map(thread => this.publicThread(thread));
        return { data, nextCursor: null, backwardsCursor: null } as T;
      }
      case 'skills/list': return { data: [{ cwd: (params.cwds as string[])[0], skills: [
        { name: 'imagegen', path: (params.cwds as string[])[0] + '/.agents/skills/imagegen/SKILL.md', enabled: true, interface: { displayName: 'Image Gen' } },
        { name: 'imagegen-off', path: (params.cwds as string[])[0] + '/.agents/skills/off/SKILL.md', enabled: false },
      ], errors: [] }] } as T;
      case 'plugin/list': return { marketplaces: [{ name: 'fixture', plugins: [
        { name: 'fixture-docs', id: 'fixture-docs@fixture', enabled: true, installed: true, interface: { displayName: 'Fixture Docs' } },
        { name: 'fixture-off', id: 'fixture-off@fixture', enabled: true, installed: false },
      ] }] } as T;
      case 'thread/read':
        if (this.rejectFullThreadRead && params.includeTurns === true) throw new Error('Full-history hydration is not supported for paginated threads.');
        return { thread: this.publicThread(this.requireThread(params), params.includeTurns === false) } as T;
      case 'thread/resume': {
        const thread = this.requireThread(params);
        this.detached.delete(thread.id);
        if (typeof params.developerInstructions === 'string') this.configuredInstructions.set(thread.id, params.developerInstructions);
        if (record(params.config)['tools.update_plan.enabled'] === true) this.planEnabled.add(thread.id);
        if (record(params.config)['features.concurrent_reasoning_summaries'] === false) this.incrementalSummaries.add(thread.id);
        if (record(params.config)['features.step_model_switching'] === true) this.stepModelSwitching.add(thread.id);
        if (this.updateTimestampOnResume) thread.recencyAt = thread.updatedAt = this.now();
        return this.response(thread, params.excludeTurns === true) as T;
      }
      case 'thread/turns/list': {
        const turns = [...this.requireThread(params).turns].reverse();
        const start = typeof params.cursor === 'string' ? turns.findIndex(turn => turn.id === params.cursor) + 1 : 0;
        const data = turns.slice(start, start + Number(params.limit ?? 20));
        const history = this.normalizeActiveHistoryAsInterrupted ? data.map(turn => turn.status === 'inProgress' ? { ...turn, status: 'interrupted', completedAt: undefined } : turn) : data;
        const view = params.itemsView === 'notLoaded' ? history.map(turn => ({ ...turn, items: [], itemsView: 'notLoaded' })) :
          this.omitHistoryItemTimes ? history.map(turn => ({ ...turn, items: turn.items.map(item => ({ ...item, startedAtMs: undefined, completedAtMs: undefined })) })) : history;
        return { data: copy(view), nextCursor: start + data.length < turns.length ? data.at(-1)?.id : null } as T;
      }
      case 'thread/items/list': {
        const turn = this.requireThread(params).turns.find(turn => turn.id === params.turnId);
        if (!turn) throw new Error('Fixture turn not found.');
        const start = typeof params.cursor === 'string' ? Number(params.cursor) : 0;
        const data = turn.items.slice(start, start + Number(params.limit ?? 50)).map(item => ({
          turnId: turn.id, item: this.omitHistoryItemTimes ? { ...item, startedAtMs: undefined, completedAtMs: undefined } : item, startedAtMs: this.omitHistoryItemTimes ? null : item.startedAtMs ?? null, completedAtMs: this.omitHistoryItemTimes ? null : item.completedAtMs ?? null, outputDeferred: false,
        }));
        return { data: copy(data), nextCursor: start + data.length < turn.items.length ? String(start + data.length) : null } as T;
      }
      case 'thread/goal/get': return { goal: copy(this.goals.get(this.requireThread(params).id) ?? null) } as T;
      case 'thread/goal/set': {
        const threadId = this.requireThread(params).id, previous = this.goals.get(threadId);
        if (params.origin !== 'user') throw new Error('Expected user goal authorization');
        const objective = typeof params.objective === 'string' ? params.objective : previous?.objective;
        if (!objective) throw new Error('No goal set on this thread');
        const now = this.now() / 1000;
        const goal: ThreadGoal = { threadId, objective, status: (params.status as GoalStatus | undefined) ?? previous?.status ?? 'active',
          tokenBudget: previous?.tokenBudget ?? null, tokensUsed: previous?.tokensUsed ?? 0,
          timeUsedSeconds: previous?.timeUsedSeconds ?? 0, createdAt: previous?.createdAt ?? now, updatedAt: now };
        this.goals.set(threadId, goal);
        this.emit('thread/goal/updated', { threadId, goal: copy(goal), turnId: null });
        return { goal: copy(goal) } as T;
      }
      case 'thread/goal/clear': {
        const threadId = this.requireThread(params).id;
        if (params.origin !== 'user') throw new Error('Expected user goal authorization');
        const cleared = this.goals.delete(threadId);
        if (cleared) this.emit('thread/goal/cleared', { threadId });
        return { cleared } as T;
      }
      case 'thread/settings/update': {
        const thread = this.requireThread(params);
        if (typeof params.model === 'string') thread.model = params.model;
        if (typeof params.effort === 'string') thread.reasoningEffort = params.effort;
        if (typeof params.cwd === 'string') thread.cwd = params.cwd;
        thread.updatedAt = this.now();
        this.emit('thread/settings/updated', { threadId: thread.id, threadSettings: { model: thread.model, modelProvider: thread.modelProvider, effort: thread.reasoningEffort } });
        return {} as T;
      }
      case 'thread/name/set': {
        const thread = this.requireThread(params);
        thread.name = typeof params.name === 'string' ? params.name : null;
        thread.updatedAt = this.now();
        this.emit('thread/name/updated', { threadId: thread.id, threadName: thread.name ?? '' });
        return {} as T;
      }
      case 'thread/fork': {
        const source = this.requireThread(params);
        if (source.turns.some(turn => turn.status === 'inProgress')) throw new Error('Cannot fork before the active turn ends.');
        const before = typeof params.beforeTurnId === 'string' ? params.beforeTurnId : undefined;
        const last = typeof params.lastTurnId === 'string' ? params.lastTurnId : undefined;
        let turns = copy(source.turns);
        if (before) turns = turns.slice(0, Math.max(0, turns.findIndex(turn => turn.id === before)));
        if (last) turns = turns.slice(0, Math.max(0, turns.findIndex(turn => turn.id === last) + 1));
        const now = this.now();
        const config = record(params.config);
        const thread: Thread = {
          ...copy(source), id: this.id('thread'), name: null, turns, queue: [], forkedFromId: source.id,
          // Forking from an older turn doesn't inherit the source's live settings.
          model: !this.ignoreForkSettings && typeof params.model === 'string' ? params.model : 'fixture',
          modelProvider: !this.ignoreForkSettings && typeof params.modelProvider === 'string' ? params.modelProvider : 'openai',
          reasoningEffort: !this.ignoreForkSettings && typeof config.model_reasoning_effort === 'string' ? config.model_reasoning_effort : 'medium',
          createdAt: now, updatedAt: now, recencyAt: now, status: { type: 'idle' },
        };
        this.threads.set(thread.id, thread);
        if (typeof params.developerInstructions === 'string') this.configuredInstructions.set(thread.id, params.developerInstructions);
        if (config['tools.update_plan.enabled'] === true) this.planEnabled.add(thread.id);
        if (config['features.concurrent_reasoning_summaries'] === false) this.incrementalSummaries.add(thread.id);
        if (config['features.step_model_switching'] === true) this.stepModelSwitching.add(thread.id);
        const goal = this.goals.get(source.id);
        if (goal && params.deferGoalContinuation === true) this.goals.set(thread.id, { ...copy(goal), threadId: thread.id });
        this.emit('thread/started', { thread: this.publicThread(thread), threadId: thread.id });
        return this.response(thread) as T;
      }
      case 'thread/archive': {
        const thread = this.requireThread(params); thread.archived = true; return {} as T;
      }
      case 'thread/delete': {
        const thread = this.requireThread(params);
        if ([...this.threads.values()].some(child => child.forkedFromId === thread.id)) {
          throw new Error('Cannot delete thread: forked history still references it');
        }
        this.threads.delete(thread.id);
        this.emit('thread/deleted', { threadId: thread.id });
        return {} as T;
      }
      case 'thread/backgroundTerminals/terminate': {
        if (this.rejectBackgroundTermination) return { terminated: false } as T;
        const own = this.terminals.get(String(params.processId));
        if (!own || own.threadId !== params.threadId || own.item.status !== 'inProgress') return { terminated: false } as T;
        // Completion arrives before the RPC returns, as it may in native Codex.
        this.finishTerminal(String(params.processId), true, 143);
        return { terminated: true } as T;
      }
      case 'thread/backgroundTerminals/list':
        return { data: [...this.terminals.values()].filter(entry => entry.threadId === params.threadId && entry.item.status === 'inProgress').map(({ item }) => ({ itemId: item.id, processId: item.processId })), nextCursor: null } as T;
      case 'thread/queue/add': {
        const thread = this.requireThread(params);
        const queued: Queued = { id: this.id('queued'), input: Array.isArray(params.input) ? copy(params.input) : [], clientUserMessageId: typeof params.clientUserMessageId === 'string' ? params.clientUserMessageId : this.id('client') };
        thread.queue.push(queued); this.emit('thread/queue/changed', { threadId: thread.id });
        // Codex advances an accepted native submission when the thread is idle.
        if (thread.status.type === 'idle') setTimeout(() => {
          const index = thread.queue.findIndex(value => value.id === queued.id);
          if (thread.status.type !== 'idle' || index < 0) return;
          const [next] = thread.queue.splice(index, 1);
          this.emit('thread/queue/changed', { threadId: thread.id });
          this.startQueued(thread, next);
        }, 0);
        return { queuedSubmission: copy(queued) } as T;
      }
      case 'thread/queue/list': return { data: copy(this.requireThread(params).queue), nextCursor: null } as T;
      case 'thread/queue/delete': {
        const thread = this.requireThread(params), id = typeof params.queuedSubmissionId === 'string' ? params.queuedSubmissionId : '';
        thread.queue = thread.queue.filter(value => value.id !== id); this.emit('thread/queue/changed', { threadId: thread.id }); return {} as T;
      }
      case 'thread/queue/start': {
        const thread = this.requireThread(params);
        if (thread.status.type === 'active') throw new Error('Expected idle test thread.');
        const requested = typeof params.queuedSubmissionId === 'string' ? params.queuedSubmissionId : undefined;
        const index = requested ? thread.queue.findIndex(value => value.id === requested) : 0;
        const queued = thread.queue[index];
        if (!queued) throw new Error('Queued test submission not found.');
        thread.queue.splice(index, 1);
        this.emit('thread/queue/changed', { threadId: thread.id });
        return { turn: copy(this.startQueued(thread, queued)) } as T;
      }
      case 'turn/start': {
        const thread = this.requireThread(params);
        if (this.detached.has(thread.id)) throw new Error('Thread must be resumed on the replacement app-server.');
        if (typeof params.cwd === 'string') thread.cwd = params.cwd;
        if (typeof params.model === 'string') thread.model = params.model;
        if (typeof params.effort === 'string') thread.reasoningEffort = params.effort;
        if (inputText(Array.isArray(params.input) ? params.input : []) === 'fixture-reject-edit') throw new Error('Fixture rejected the replacement.');
        const input = Array.isArray(params.input) ? copy(params.input) : [];
        const prompt = inputText(input);
        const backdate = /^long-progress-(checklist|already-planned|ending)$/.test(prompt) ? 100_000 : prompt === 'no-tool-held' ? 65_000 : prompt === 'activity-clock-split' ? 50_000 : 0;
        const turn: Turn = { id: this.id('turn'), items: [], status: 'inProgress', startedAt: (this.now() - backdate) / 1000, model: thread.model, reasoningEffort: thread.reasoningEffort };
        thread.turns.push(turn); thread.status = { type: 'active' }; thread.updatedAt = this.now();
        const clientId = typeof params.clientUserMessageId === 'string' ? params.clientUserMessageId : this.id('client');
        if (inputText(input) === 'interrupted-on-admission') {
          this.emitUser(thread, turn, input, clientId);
          turn.status = 'interrupted'; turn.completedAt = this.now() / 1000;
          thread.status = { type: 'idle' };
          return { turn: copy(turn) } as T;
        }
        if (thread.model === 'fixture-text' && inputText(input) === 'reply-before-echo') {
          this.emit('turn/started', { threadId: thread.id, turn: copy(turn) });
          // The reply can start streaming before the RPC response or user echo.
          this.emitAgent(thread, turn, 'Reply after model switch.');
          setTimeout(() => {
            this.emitUser(thread, turn, input, clientId);
            turn.items.unshift(turn.items.pop()!); // Native history retains the user item first.
            this.finish(thread, turn, 'completed');
          }, 0);
        } else setTimeout(() => this.begin(thread, turn, input, clientId), 0);
        return { turn: copy(turn) } as T;
      }
      case 'turn/settings/update': {
        const thread = this.requireThread(params);
        if (!this.stepModelSwitching.has(thread.id)) throw new Error('turn settings updates require the step_model_switching feature');
        const turn = thread.turns.find(value => value.id === params.turnId && value.status === 'inProgress');
        if (!turn || this.rejectTurnSettings) return { status: 'targetUnavailable' } as T;
        this.turnSettings.set(turn.id, {
          model: typeof params.model === 'string' ? params.model : turn.model,
          effort: typeof params.effort === 'string' ? params.effort : turn.reasoningEffort,
        });
        return { status: 'applied' } as T;
      }
      case 'turn/steer': {
        const thread = this.requireThread(params);
        const turn = thread.turns.find(value => value.id === params.expectedTurnId && value.status === 'inProgress');
        if (!turn) throw new Error('Expected active test turn.');
        this.steeredSettings.push(copy(this.turnSettings.get(turn.id) ?? { model: turn.model, effort: turn.reasoningEffort }));
        const input = Array.isArray(params.input) ? copy(params.input) : [];
        const clientId = typeof params.clientUserMessageId === 'string' ? params.clientUserMessageId : this.id('client');
        if (inputText(input) === 'steer to a separate reply') {
          const position = turn.items.length;
          this.emitAgent(thread, turn, 'Reply to the steering message.');
          this.emitUser(thread, turn, input, clientId);
          turn.items.splice(position, 0, turn.items.pop()!);
        } else setTimeout(() => this.emitUser(thread, turn, input, clientId), 0);
        return { turnId: turn.id } as T;
      }
      case 'turn/interrupt': {
        const thread = this.requireThread(params), turn = thread.turns.find(value => value.id === params.turnId);
        if (turn && turn.status === 'inProgress') {
          if (this.interruptDelayMs) setTimeout(() => this.finish(thread, turn, 'interrupted'), this.interruptDelayMs);
          else this.finish(thread, turn, 'interrupted');
        }
        return {} as T;
      }
      default: throw new Error(`Fake Codex does not implement ${method}`);
    }
  }

  private startQueued(thread: Thread, queued: Queued): Turn {
    const turn: Turn = { id: this.id('turn'), items: [], status: 'inProgress', startedAt: this.now() / 1000, model: thread.model, reasoningEffort: thread.reasoningEffort };
    thread.turns.push(turn); thread.status = { type: 'active' }; thread.updatedAt = this.now();
    setTimeout(() => this.begin(thread, turn, copy(queued.input), queued.clientUserMessageId), 0);
    return turn;
  }
  private begin(thread: Thread, turn: Turn, input: unknown[], clientId: string) {
    if (turn.status !== 'inProgress') return;
    this.emit('thread/status/changed', { threadId: thread.id, status: { type: 'active' } });
    const longProgress = /^long-progress-(checklist|already-planned|ending)$/.test(inputText(input));
    this.emit('turn/started', { threadId: thread.id, turn: longProgress ? { ...copy(turn), startedAt: (this.now() - 100_000) / 1000 } : copy(turn) });
    this.emitUser(thread, turn, input, clientId);
    const prompt = inputText(input);
    if (prompt.includes('test typed skill')) {
      const skill = input.find(item => (item as Item).type === 'skill') as Item | undefined;
      this.answer(thread, turn, skill?.name === 'imagegen' && skill.path === thread.cwd + '/.agents/skills/imagegen/SKILL.md'
        ? 'Native typed skill received.' : 'Missing typed skill.');
      return;
    }
    if (prompt.includes('test inline capabilities')) {
      const skill = input.find(item => (item as Item).type === 'skill') as Item | undefined;
      const plugin = input.find(item => (item as Item).type === 'mention') as Item | undefined;
      this.answer(thread, turn, skill?.name === 'imagegen' && skill.path === thread.cwd + '/.agents/skills/imagegen/SKILL.md'
        && plugin?.name === 'fixture-docs' && plugin.path === 'plugin://fixture-docs@fixture' ? 'Native skill and plugin inputs received.' : 'Missing native inputs.');
      return;
    }
    if (prompt === 'no-tool-held') {
      this.held.set(thread.id, { thread, turn });
      return;
    }
    if (prompt === 'fail-before-reply') {
      turn.error = { message: 'Fixture Codex could not connect to the model.', codexErrorInfo: null, additionalDetails: null };
      this.finish(thread, turn, 'failed');
      return;
    }
    if (prompt === 'activity-clock-split') {
      const now = this.now();
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**First work segment.**'], content: [], startedAtMs: now - 50_000, completedAtMs: now - 42_000 });
      this.emitAgent(thread, turn, 'An update between work segments.', now - 42_000);
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**Second work segment.**'], content: [], startedAtMs: now - 2_000, completedAtMs: now - 500 });
      this.held.set(thread.id, { thread, turn });
      if (this.releaseRequested.delete(thread.id)) this.release();
      return;
    }
    if (longProgress || prompt === 'short-progress-checklist') {
      this.held.set(thread.id, { thread, turn });
      if (prompt === 'long-progress-already-planned' && this.planEnabled.has(thread.id)) this.updateProgress([{ step: 'Existing plan step', status: 'inProgress' }]);
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'check sidebar', commandActions: [], aggregatedOutput: 'Checked.', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'check browser', commandActions: [], aggregatedOutput: 'Checked.', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**Checking the sidebar.**'], content: [] });
      if (prompt === 'long-progress-ending') this.answer(thread, turn, 'Completed without needing a plan.');
      return;
    }
    if (prompt === 'single-tool-live') {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'echo single-call', commandActions: [], aggregatedOutput: 'Checked.', exitCode: 0 });
      this.held.set(thread.id, { thread, turn });
      return;
    }
    if (prompt === 'work-header-boundaries') {
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**First work item.**'], content: [] });
      this.emitAgent(thread, turn, '  ');
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**Second work item.**'], content: [] });
      this.emitAgent(thread, turn, '');
      this.held.set(thread.id, { thread, turn });
      if (this.releaseRequested.delete(thread.id)) this.release();
      return;
    }
    if (prompt === 'file-diff-card') {
      this.fixtureTool(thread, turn, { type: 'fileChange', changes: [
        { path: 'src/diagram.ts', kind: { type: 'update' }, diff: '@@ -1,2 +1,2 @@\r\n-export const radius = 6;\r\n+export const radius = 8;\r\n export const diameter = radius * 2;\r\n' },
        { path: 'docs/new.md', kind: { type: 'add' }, diff: '# New document\n' },
        { path: 'docs/old.md', kind: { type: 'delete' }, diff: '# Old document\n' },
      ] });
      this.answer(thread, turn, 'Fixture edits complete.');
      return;
    }
    if (prompt === 'partial-shell-and-sqlite') {
      for (const command of [
        "/bin/zsh -lc \"python3 -c 'from itertools import product,combinations,permutations\nfor k in range(1,10):",
        "/bin/zsh -lc \"node -e 'console.log(",
        "sqlite3 -readonly stats.sqlite 'SELECT 1;'",
        "/bin/zsh -lc \"sqlite3 stats.sqlite 'SELECT",
      ]) this.fixtureTool(thread, turn, { type:'commandExecution', command, commandActions:[], aggregatedOutput:'1', exitCode: 0 });
      this.answer(thread, turn, 'Fixture partial shell and SQLite complete.');
      return;
    }
    if (prompt === 'mixed-quoted-rg') {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: mixedQuotedSearch, commandActions: [], aggregatedOutput: 'src/demo.ts:12:strength\n', exitCode: 0 });
      this.answer(thread, turn, 'Fixture mixed-quoted search complete.');
      return;
    }
    if (prompt === 'git-activity-views') {
      for (const [command, aggregatedOutput] of [
        ['ls -la src', 'main.ts\n'],
        ['grep -n needle src/main.ts', '7:needle\n'],
        ['git status --short', 'M  stage.ts\n M work.ts\n?? new.ts\n'],
        ['git diff', 'diff --git a/main.ts b/main.ts\n--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-before\n+after\n'],
      ]) this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [], aggregatedOutput, exitCode: 0 });
      this.answer(thread, turn, 'Fixture Git views ready.');
      return;
    }
    if (prompt === 'grouped-shell-card') {
      this.fixtureTool(thread, turn, {
        type: 'commandExecution', command: "/bin/zsh -lc \"rg -n TODO src | head -n 2 &&\ntail -n 2 README.md &&\nsed -n '1,3p' package.json\"",
        commandActions: [], aggregatedOutput: 'src/app.ts:4:// TODO\nsetup\nrun\n{\n  "name": "fixture"\n}\n', exitCode: 0,
      });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'nl -ba src/config.ts', commandActions: [],
        aggregatedOutput: '     1\texport const count = 40;\n', exitCode: 0 });
      this.answer(thread, turn, 'Fixture shell group complete.');
      return;
    }
    if (prompt === 'tool-card-parity') {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'git status --short', commandActions: [], aggregatedOutput: 'Shell result', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'webSearch', query: 'Example search', results: [{ title: 'Search result', url: 'https://example.com' }] });
      this.fixtureTool(thread, turn, { type: 'mcpToolCall', server: 'fixture', tool: 'lookup', arguments: { query: 'Example lookup' }, result: { content: [{ type: 'text', text: 'MCP result' }] }, error: null });
      this.answer(thread, turn, 'All fixture tools completed.');
      return;
    }
    if (prompt === 'python-tool-overlay') {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: "python3 - <<PY\ndef f(x):\n    return x + 1\n\nprint(f(4))\nPY", commandActions: [], aggregatedOutput: '5', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'python demo.py', commandActions: [], aggregatedOutput: 'Fixture Python file output', exitCode: 0 });
      this.answer(thread, turn, 'The Python commands finished.\n\n```python\nprint(5)\n```');
      return;
    }
    if (prompt === 'node-source-overlay') {
      for (const command of [
        "node -e 'const x={a:1};console.log(x)'",
        "node <<'JS'\nconst y={b:2};console.log(y)\nJS\nnode --test tests/example.mjs",
      ]) this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [], aggregatedOutput: 'Node output', exitCode: 0 });
      this.answer(thread, turn, 'Fixture Node source complete.');
      return;
    }
    if (prompt === 'python-heredoc-tool-overlay') {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: pythonHeredocCommand, commandActions: [], aggregatedOutput: 'Fixture Python response', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: partialPythonHeredocCommand, commandActions: [], aggregatedOutput: 'Fixture recorded output', exitCode: 0 });
      this.answer(thread, turn, 'Fixture Python heredocs complete.');
      return;
    }
    if (prompt === 'python-inline-tool-overlay') {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: "/bin/zsh -lc 'python -c '\"'\"'print(\"hi\")'\"'\"''", commandActions: [], aggregatedOutput: 'hi\n', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: "cat README.md; python -c 'x=2;print(x)'; rg TODO src | head -n 4", commandActions: [], aggregatedOutput: 'readme\n2\nsrc/app.ts:TODO\n', exitCode: 0 });
      this.answer(thread, turn, 'Fixture inline Python complete.');
      return;
    }
    if (prompt === 'colored-tool-logs') {
      for (const [command, aggregatedOutput] of [
        ['cargo test', "   Compiling canvas v0.1.0\n    Finished test profile in 0.81s\n     Running unittests src/lib.rs\n\nrunning 3 tests\ntest parse::valid ... ok\ntest parse::empty ... ok\ntest parse::invalid ... FAILED\n\nfailures:\ntest result: FAILED. 2 passed; 1 failed; 0 ignored"],
        ['cargo build 2>&1 | tail', "   Compiling canvas v0.1.0\nwarning: unused variable: `value`\n --> src/main.rs:4:9\n  |\n4 |     let value = 42;\n  |         ^^^^^ help: use an underscore\n    Finished dev profile in 0.34s"],
        ['clang++ -std=c++20 main.cpp', "main.cpp:6:12: error: expected ';' after return statement\n    6 |   return 0\n      |           ^\n      |           ;\n1 error generated."],
        ['python3 -m pip install numpy', "Collecting numpy\n  Downloading numpy-2.2.0.whl (15.2 MB)\nInstalling collected packages: numpy\nSuccessfully installed numpy-2.2.0\nWARNING: The script is installed outside PATH.\n[notice] A new release of pip is available"],
        ['cargo check; cargo test', "    Finished dev profile in 0.17s\ntest parse::empty ... ok\ntest result: ok. 1 passed; 0 failed"],
        ['cargo test; cat README.md', "test result: ok. 1 passed; 0 failed\nERROR: this is just text from README.md"],
        ['cargo check --color=always', '\x1b[38;2;12;34;56mCompiling\x1b[0m sample'],
      ]) this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [], aggregatedOutput, exitCode: 0 });
      this.answer(thread, turn, 'Fixture command logs complete.');
      return;
    }
    if (prompt === 'compiler-tool-icons') {
      for (const [command, aggregatedOutput] of [
        ['cargo check 2>&1 | tail -n 5', 'Finished dev profile\n'],
        ['g++ -std=c++20 main.cpp -o main |& head', 'Compiled\n'],
        ['javac -d out Main.java', 'Compiled\n'],
        ['java -cp out Main', 'Hello\n'],
        ['cargo test | tail; clang++ main.cpp | head; rg TODO src | head', 'test result: ok\nCompiled\nTODO\n'],
      ]) this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [], aggregatedOutput, exitCode: 0 });
      this.answer(thread, turn, 'Fixture compiler commands complete.');
      return;
    }
    if (prompt === 'windows-tool-overlay') {
      const cmd = String.raw`"C:\WINDOWS\system32\cmd.exe" /c ' git status --short --branch'`;
      const powershell = String.raw`"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe" -Command 'git ls-tree -r --full-tree HEAD'`;
      const output = Array.from({ length: 140 }, (_, index) => `Output line ${index + 1}`).join('\n');
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: cmd, commandActions: [], aggregatedOutput: output, exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: powershell, commandActions: [], aggregatedOutput: 'Fixture PowerShell output', exitCode: 0 });
    }
    if (prompt === 'long-tool-activity') {
      const command = 'printf %s ' + 'x'.repeat(1800) + '-command-end';
      this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [{ type: 'unknown' }], aggregatedOutput: 'Fixture output', exitCode: 0 });
      this.fixtureTool(thread, turn, { type: 'mcpToolCall', server: 'server' + 'x'.repeat(420), tool: 'operation' + 'y'.repeat(900) + '-tool-end', arguments: { content: 'z'.repeat(1000) }, result: { content: [{ type: 'text', text: 'Fixture MCP output' }] }, error: null });
      this.held.set(thread.id, { thread, turn });
      return;
    }
    if (prompt === 'tool-rendering-output') {
      for (const [command, aggregatedOutput] of [
        ['nl -ba script.py', '     4\tdef work():\n     5\t    return 42\n'],
        ['rg -n needle src | head', 'src/main.ts:11:const needle = 42;\nsrc/other.ts:8:needle()\n'],
        ['jq . data.json | head', '{"big":9007199254740993,"ok":true}'],
      ]) {
        this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [{ type: 'unknown' }], aggregatedOutput, exitCode: 0 });
      }
      this.answer(thread, turn, 'Fixture formatted outputs.');
      return;
    }
    if (prompt === 'codex-tool-activity' || prompt === 'codex-tool-activity-live') {
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**Checking the project.**'], content: [] });
      for (const [action, command] of [['read', 'cat README.md'], ['search', 'rg Setup README.md']]) {
        this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [{ type: action }], aggregatedOutput: 'Fixture exploration result', exitCode: 0 });
      }
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'npm test', commandActions: [{ type: 'unknown' }], aggregatedOutput: 'Fixture shell output', exitCode: 0 });
      for (const tool of ['search', 'fetch']) {
        this.fixtureTool(thread, turn, { type: 'mcpToolCall', server: 'openai_developer_docs', tool, arguments: { query: 'sandbox' }, result: { content: [{ type: 'text', text: 'Fixture documentation' }, { type: 'text', text: '{"large":9007199254740993}' }], structuredContent: { matches: [{ id: 7, ready: true }] } }, error: null });
      }
      if (prompt === 'codex-tool-activity') this.answer(thread, turn, 'All fixture tools completed.');
      return;
    }
    if (prompt === 'missing-thinking') {
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: [], content: [] });
      const reasoning: Item = { type: 'reasoning', id: this.id('reasoning'), summary: [], content: [] };
      turn.items.push(reasoning);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, item: copy(reasoning) });
      this.emit('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, summaryIndex: 0, delta: '**A real streamed summary.**' });
      this.emit('item/completed', { threadId: thread.id, turnId: turn.id, item: copy(reasoning) });
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['**A retained summary.**'], content: [] });
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: [' '], content: [] });
      this.answer(thread, turn, 'Fixture answer after reasoning.');
      return;
    }
    if (prompt === 'thinking-wrap') {
      const reasoning: Item = { type: 'reasoning', id: this.id('reasoning'), summary: [], content: [] };
      turn.items.push(reasoning);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: this.now(), item: copy(reasoning) });
      const notify = (method: string, value: Record<string, unknown>) =>
        this.emit(method, { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, ...value });
      notify('item/reasoning/textDelta', { contentIndex: 0, delta: '**Raw content should not displace the summary.**' });
      notify('item/reasoning/summaryTextDelta', { summaryIndex: 0, delta: '**Checking layout**\n\nThis is the summary body.' });
      notify('item/reasoning/summaryTextDelta', { summaryIndex: 1, delta: '**Evaluating the updated layout across a deliberately narrow viewport with a long summary title**' });
      notify('item/reasoning/summaryTextDelta', { summaryIndex: 0, delta: ' More body text in an earlier part.' });
      notify('item/reasoning/textDelta', { contentIndex: 1, delta: 'Another content fragment.' });
      return;
    }
    if (prompt === 'body-only-reasoning') {
      this.fixtureTool(thread, turn, { type: 'reasoning', summary: ['Checking an unformatted summary.\n\nContinuing to inspect the issue.'], content: ['**Unrelated raw title**'] });
      this.held.set(thread.id, { thread, turn });
      if (this.releaseRequested.delete(thread.id)) this.release();
      return;
    }
    if (prompt === 'native-sleep-held' || prompt === 'native-update-sleep-held') {
      const item: Item = { type: 'sleep', id: this.id('sleep'), durationMs: prompt === 'native-update-sleep-held' ? 8_000 : 30_000, startedAtMs: this.now() };
      turn.items.push(item);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: item.startedAtMs, item: copy(item) });
      this.held.set(thread.id, { thread, turn });
      return;
    }
    if (prompt === 'live-title-before-section-done') {
      const reasoning: Item = { type: 'reasoning', id: this.id('reasoning'), summary: [], content: [] };
      turn.items.push(reasoning);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, item: copy(reasoning) });
      this.held.set(thread.id, { thread, turn });
      // Codex 0.179 forwards incremental deltas only outside sequential-cutoff mode.
      if (this.incrementalSummaries.has(thread.id))
        this.emit('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, summaryIndex: 0, delta: 'Inspecting files' });
      return;
    }
    if (prompt === 'mixed-reasoning-summary') {
      const reasoning: Item = { type: 'reasoning', id: this.id('reasoning'), summary: [], content: ['unrelated private reasoning'] };
      turn.items.push(reasoning);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, item: copy(reasoning) });
      for (const [summaryIndex, delta] of [[0, '**Reading files**\n\nDetails'], [1, 'Checking the test'], [1, ' results.']] as const)
        this.emit('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, summaryIndex, delta });
      this.emit('item/reasoning/textDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, contentIndex: 0, delta: 'unrelated private reasoning' });
      reasoning.summary = ['**Reading files**\n\nDetails', 'Checking the test results.'];
      this.emit('item/completed', { threadId: thread.id, turnId: turn.id, item: copy(reasoning) });
      this.held.set(thread.id, { thread, turn });
      if (this.releaseRequested.delete(thread.id)) this.release();
      return;
    }
    if (/slow|thinking-live/i.test(prompt)) {
      const reasoning: Item = { type: 'reasoning', id: this.id('reasoning'), summary: [], content: [] };
      turn.items.push(reasoning); this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: this.now(), item: copy(reasoning) });
      this.emit('item/reasoning/textDelta', { threadId: thread.id, turnId: turn.id, itemId: reasoning.id, contentIndex: 0, delta: 'Thinking while streaming. ' });
      const agent: Item = { type: 'agentMessage', id: this.id('message'), text: '',
        ...(prompt === 'slow notification commentary only' ? { phase: 'commentary' } : {}) };
      turn.items.push(agent); this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: this.now(), item: copy(agent) });
      agent.text = 'streaming ';
      this.emit('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: agent.id, delta: agent.text });
      this.held.set(thread.id, { thread, turn, agent });
      if (this.releaseRequested.delete(thread.id)) this.release();
      return;
    }
    if (prompt === 'stream-image-fixture' || prompt === 'stream-image-unphased-fixture') {
      const commentary: Item = { type: 'agentMessage', id: this.id('message'), text: '![Commentary](./commentary.png)', phase: 'commentary' };
      turn.items.push(commentary);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, item: copy(commentary) });
      this.emit('item/completed', { threadId: thread.id, turnId: turn.id, item: copy(commentary) });
      const agent: Item = { type: 'agentMessage', id: this.id('message'), text: '', ...(prompt === 'stream-image-fixture' ? { phase: 'final_answer' } : {}) };
      turn.items.push(agent);
      this.emit('item/started', { threadId: thread.id, turnId: turn.id, item: copy(agent) });
      agent.text = prompt === 'stream-image-fixture' ? '![Delayed image](./slow.png)\n\n![Second image](./second' : 'Before image.\n\n![Phase-less image]';
      this.emit('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: agent.id, delta: agent.text });
      this.held.set(thread.id, { thread, turn, agent });
      return;
    }
    if (prompt === 'long-shell-output') this.fixtureTool(thread, turn, {
      type: 'commandExecution', command: 'print long log', commandActions: [],
      aggregatedOutput: 'first line\n    indented: TOKEN' + 'x'.repeat(1400) + '\nlast line\n', exitCode: 0,
    });
    if (prompt === 'numeric-selection-example') { this.answer(thread, turn, numericIdentifierExample.text); return; }
    if (/use-tool/i.test(prompt)) this.tool(thread, turn);
    this.answer(thread, turn, prompt.includes('OK') ? 'OK' : `Fixture reply: ${prompt || 'annotation'}`);
  }
  private emitUser(thread: Thread, turn: Turn, input: unknown[], clientId: string) {
    if (turn.status !== 'inProgress') return;
    const item: Item = { type: 'userMessage', id: this.id('user'), clientId, content: copy(input) };
    turn.items.push(item);
    const now = this.now();
    this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: now, item: copy(item) });
    item.completedAtMs = now;
    this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: now, item: copy(item) });
  }
  private fixtureTool(thread: Thread, turn: Turn, value: Omit<Item, 'id'> & { type: string; startedAtMs?: number; completedAtMs?: number }) {
    const { completedAtMs, ...details } = value;
    const item: Item = { ...details, id: this.id(value.type), status: 'inProgress', startedAtMs: value.startedAtMs ?? this.now() };
    turn.items.push(item);
    this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: item.startedAtMs, item: copy(item) });
    item.status = 'completed'; item.completedAtMs = completedAtMs ?? this.now();
    this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: item.completedAtMs, item: copy(item) });
  }
  private tool(thread: Thread, turn: Turn) {
    const now = this.now();
    const item: Item = { type: 'commandExecution', id: this.id('command'), command: 'read hello.txt', cwd: thread.cwd, status: 'inProgress', commandActions: [], aggregatedOutput: null, exitCode: null, durationMs: null, startedAtMs: now };
    turn.items.push(item);
    this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: now, item: copy(item) });
    this.emit('item/commandExecution/outputDelta', { threadId: thread.id, turnId: turn.id, itemId: item.id, delta: 'fixture tool output\n' });
    item.status = 'completed'; item.aggregatedOutput = 'fixture tool output\n'; item.exitCode = 0; item.durationMs = 2; item.completedAtMs = this.now();
    this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: item.completedAtMs, item: copy(item) });
  }
  private answer(thread: Thread, turn: Turn, answer: string) {
    this.emitAgent(thread, turn, answer);
    this.finish(thread, turn, 'completed');
  }
  private emitAgent(thread: Thread, turn: Turn, answer: string, at?: number) {
    if (turn.status !== 'inProgress') return;
    const item: Item = { type: 'agentMessage', id: this.id('message'), text: '', ...(at !== undefined ? { startedAtMs: at } : {}) };
    turn.items.push(item); const now = at ?? this.now();
    this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: now, item: copy(item) });
    this.emit('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: item.id, delta: answer.slice(0, Math.max(1, Math.ceil(answer.length / 2))) });
    item.text = answer; item.completedAtMs = at ?? this.now();
    this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: item.completedAtMs, item: copy(item) });
  }
  private finish(thread: Thread, turn: Turn, status: 'completed' | 'interrupted' | 'failed', omitCompletion = false, omitIdle = false) {
    if (turn.status !== 'inProgress') return;
    turn.status = status; turn.completedAt = this.now() / 1000; thread.status = { type: 'idle' }; thread.updatedAt = this.now(); thread.recencyAt = thread.updatedAt; this.held.delete(thread.id);
    if (!omitIdle) this.emit('thread/status/changed', { threadId: thread.id, status: { type: 'idle' } });
    if (!omitCompletion) this.emit('turn/completed', { threadId: thread.id, turn: copy(turn) });
    if (status === 'completed' && thread.queue.length) {
      const queued = thread.queue.shift()!;
      this.emit('thread/queue/changed', { threadId: thread.id });
      this.queueHandoff(() => this.startQueued(thread, queued));
    }
  }
  repeatActiveTurnStarted() {
    for (const { thread, turn } of this.held.values()) {
      this.emit('turn/started', { threadId: thread.id, turn: copy(turn) });
    }
  }
  startOutsideCanvas(threadId: string, message: string) {
    const thread = this.requireThread({ threadId });
    this.startQueued(thread, { id: this.id('queued'), input: [{ type: 'text', text: message }], clientUserMessageId: this.id('external') });
  }
  reportInterruptionEvidence() {
    for (const { thread, turn } of this.held.values()) {
      this.emit('hook/completed', { threadId: thread.id, turnId: 'unrelated-turn', run: { eventName: 'stop', status: 'blocked' } });
      this.emit('hook/completed', { threadId: thread.id, turnId: turn.id, run: { eventName: 'preToolUse', status: 'blocked', entries: ['secret hook output'] } });
      this.emit('item/autoApprovalReview/completed', { threadId: thread.id, turnId: turn.id, review: { status: 'aborted', rationale: 'secret rationale' } });
      this.finish(thread, turn, 'interrupted');
    }
  }
  retryNativeTurn(message = 'Reconnecting... 2/5') {
    for (const { thread, turn } of this.held.values()) this.emit('error', {
      threadId: thread.id, turnId: turn.id, willRetry: true, error: {
        message, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 429 } },
      },
    });
  }
  failNativeWithoutCompletion() {
    for (const { thread, turn } of this.held.values()) {
      // A terminal native error but a stale turn projection.
      const error = { message: 'Fixture native generation failed.', codexErrorInfo: 'internalServerError' };
      thread.status = { type: 'systemError' }; this.held.delete(thread.id);
      this.emit('error', { threadId: thread.id, turnId: turn.id, willRetry: false, error });
      this.emit('thread/status/changed', { threadId: thread.id, status: thread.status });
    }
  }
  interruptWithoutCompletionEvent(omitIdle = false, staleActive = false, requireRejoin = false) {
    for (const { thread, turn } of this.held.values()) {
      this.finish(thread, turn, 'interrupted', true, omitIdle);
      if (staleActive) thread.status = { type: 'active' };
      if (requireRejoin) this.detached.add(thread.id);
    }
  }
  interruptWithoutRecordedBoundary() {
    for (const { thread, turn } of this.held.values()) {
      this.finish(thread, turn, 'interrupted', true, true);
      delete turn.completedAt;
    }
  }
  updateProgress(plan: unknown) {
    for (const { thread, turn } of this.held.values()) {
      this.emit('turn/plan/updated', { threadId: thread.id, turnId: turn.id, plan });
    }
  }
  addProgressCommand(command: string, aggregatedOutput = 'Checked.') {
    for (const { thread, turn } of this.held.values()) {
      this.fixtureTool(thread, turn, { type: 'commandExecution', command, commandActions: [], aggregatedOutput, exitCode: 0 });
    }
  }
  finishNativeSleep() {
    for (const { thread, turn } of this.held.values()) {
      const item = turn.items.findLast(item => item.type === 'sleep');
      if (!item) continue;
      // It can return early, so native requested duration differs from elapsed time.
      item.completedAtMs = item.startedAtMs! + 1200;
      this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: item.completedAtMs, item: copy(item) });
      this.fixtureTool(thread, turn, { type: 'commandExecution', command: 'sleep 3', commandActions: [], aggregatedOutput: '', exitCode: 0 });
    }
  }
  finishLiveReasoning() {
    for (const { thread, turn } of this.held.values()) {
      const item = turn.items.findLast(item => item.type === 'reasoning');
      if (!item) continue;
      const summary = ['Inspecting files\nRunning tests\n\nSummary body not a title.'];
      if (this.incrementalSummaries.has(thread.id))
        this.emit('item/reasoning/summaryTextDelta', { threadId: thread.id, turnId: turn.id, itemId: item.id, summaryIndex: 0, delta: '\nRunning tests\n\nSummary body not a title.' });
      item.summary = summary;
      this.emit('item/completed', { threadId: thread.id, turnId: turn.id, item: copy(item) });
    }
  }
  addPlanProse(message: string) {
    for (const { thread, turn } of this.held.values()) this.fixtureTool(thread, turn, { type: 'plan', text: message });
  }
  startProgressMcpTool(server: string, tool: string, args: Record<string, unknown> = {}) {
    const thread = [...this.threads.values()].find(thread => thread.turns.at(-1)?.status === 'inProgress' && !this.ephemeralThreads.has(thread.id));
    const turn = thread?.turns.at(-1);
    if (!thread || !turn) throw new Error('Fixture needs an active turn.');
    const item: Item = { type: 'mcpToolCall', id: this.id('mcp'), server, tool, arguments: copy(args), status: 'inProgress', startedAtMs: this.now(), result: null, error: null };
    turn.items.push(item);
    this.emit('item/started', { threadId: thread.id, turnId: turn.id, startedAtMs: item.startedAtMs, item: copy(item) });
    return () => {
      item.status = 'completed';
      item.completedAtMs = this.now();
      item.result = { content: [{ type: 'text', text: 'Fixture result' }] };
      this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: item.completedAtMs, item: copy(item) });
    };
  }
  addProgressProse(message: string) {
    for (const { thread, turn } of this.held.values()) this.emitAgent(thread, turn, message);
  }
  extendHeldMessage(delta: string) {
    for (const { thread, turn, agent } of this.held.values()) {
      if (!agent || turn.status !== 'inProgress') continue;
      agent.text = (typeof agent.text === 'string' ? agent.text : '') + delta;
      this.emit('item/agentMessage/delta', { threadId: thread.id, turnId: turn.id, itemId: agent.id, delta });
    }
  }
  release() {
    for (const thread of this.threads.values()) if (thread.status.type === 'active' && !this.held.has(thread.id)) this.releaseRequested.add(thread.id);
    for (const { thread, turn, agent } of [...this.held.values()]) {
      if (agent && turn.status === 'inProgress') {
        const current = typeof agent.text === 'string' ? agent.text : '';
        agent.text = `${current}finished.`; agent.completedAtMs = this.now();
        this.emit('item/completed', { threadId: thread.id, turnId: turn.id, completedAtMs: agent.completedAtMs, item: copy(agent) });
      }
      this.finish(thread, turn, 'completed');
    }
  }
  crash(message = 'Codex app-server stopped unexpectedly.', detachThreads = false) {
    this.started = false;
    if (detachThreads) {
      for (const id of this.threads.keys()) this.detached.add(id);
      this.interruptWithoutCompletionEvent(true);
    }
    const error = new Error(message);
    for (const listener of this.disconnects) listener(error);
  }
  seedHistory(cwd: string, count = 80, tail?: 'large-tool' | 'compaction') {
    const now = this.now();
    const thread: Thread = { id: this.id('seed'), cwd, name: null, model: 'fixture', modelProvider: 'openai', reasoningEffort: 'medium', createdAt: now, updatedAt: now, recencyAt: now, status: { type: 'idle' }, turns: [], queue: [], forkedFromId: null };
    for (let index = 0; index < count; index++) {
      const startedAt = now + index;
      const user: Item = { type: 'userMessage', id: this.id('user'), clientId: null, content: [{ type: 'text', text: `History prompt ${index}`, text_elements: [] }], startedAtMs: startedAt, completedAtMs: startedAt };
      const answer: Item = { type: 'agentMessage', id: this.id('message'), text: `History reply ${index}`, startedAtMs: startedAt + 1, completedAtMs: startedAt + 1 };
      thread.turns.push({ id: this.id('turn'), items: [user, answer], status: 'completed', startedAt: startedAt / 1000, completedAt: (startedAt + 1) / 1000 });
    }
    if (tail && thread.turns.length) {
      thread.turns.at(-1)!.items.splice(1, 0, {
        type: 'commandExecution', id: this.id('command'), command: 'fixture-command', commandActions: [],
        status: 'completed', aggregatedOutput: 'Large fixture output\n'.repeat(16_000), exitCode: 0,
      });
      if (tail === 'large-tool') {
        const reply = thread.turns.at(-1)!.items.at(-1)!;
        reply.text = 'A short paragraph in the latest reply.\n\n'.repeat(12) + reply.text;
      } else {
        // The native compaction can be the only item after the last reply.
        thread.turns.push({ id: this.id('turn'), items: [{ type: 'contextCompaction', id: this.id('compact') }],
          status: 'completed', startedAt: (now + count) / 1000 });
      }
    }
    thread.updatedAt = now + count; thread.recencyAt = thread.updatedAt;
    this.threads.set(thread.id, thread);
    return { id: thread.id, path: thread.id };
  }
  seedConversation(cwd: string, prompt: string, reply: string, earlierReply?: string) {
    const chat = this.seedHistory(cwd, earlierReply ? 50 : 1);
    const turns = this.threads.get(chat.id)!.turns;
    if (earlierReply) turns[0].items[1].text = earlierReply;
    const [user, answer] = turns.at(-1)!.items;
    user.content = [{ type: 'text', text: prompt, text_elements: [] }];
    answer.text = reply;
    return chat;
  }
  seedInitialImages(cwd: string, imageUrls: string[]) {
    const chat = this.seedHistory(cwd, 1);
    const turn = this.threads.get(chat.id)!.turns[0];
    const user = turn.items[0];
    user.content = [...user.content as unknown[], ...imageUrls.map(url => ({ type: 'image', url }))];
    turn.items.pop();
    return chat;
  }
  seedLongImageLink(cwd: string, url: string) {
    const chat = this.seedHistory(cwd, 1);
    this.threads.get(chat.id)!.turns[0].items[1].text = `![Long image link](${url})`;
    return chat;
  }
  async close() { this.started = false; }
}
