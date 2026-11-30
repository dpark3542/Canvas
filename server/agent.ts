import { realpath, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import {
  createAgentSession, DefaultResourceLoader, getAgentDir, SessionManager, SettingsManager,
  type AgentSession, type AgentSessionEvent, type ToolDefinition,
} from '@earendil-works/pi-coding-agent';
import { emptyTranscript, reduceTranscript, visibleMessages, type CanvasCommand, type HistoryPage, type Model, type PiEvent, type SessionState, type Snapshot } from '../shared.ts';
import { UNSORTED } from '../folders.ts';
import { inferredContexts, mergeContexts } from '../contexts.ts';
import { historyPage } from './history.ts';
import { expandPath, historyMessages, Sessions } from './sessions.ts';
import { CodexUsageService } from './usage.ts';

type NativeModel = { id: string; provider: string; name?: string; input?: string[] };
type Run = {
  session: AgentSession;
  cwd: string;
  view: Omit<Snapshot, 'history'>;
  historyRevision: string;
  unsubscribe: () => void;
  runPath?: string;
  disposed: boolean;
};

function modelForBrowser(model: NativeModel): Model {
  return { id: model.id, provider: model.provider, name: model.name ?? model.id, input: model.input };
}
function stateForBrowser(session: AgentSession): SessionState {
  return {
    ...(session.model ? { model: modelForBrowser(session.model) } : {}),
    thinkingLevel: session.thinkingLevel,
    isStreaming: session.isStreaming,
    isCompacting: session.isCompacting,
    steeringMode: session.steeringMode,
    followUpMode: session.followUpMode,
    ...(session.sessionFile ? { sessionFile: session.sessionFile } : {}),
    sessionId: session.sessionId,
    ...(session.sessionName ? { sessionName: session.sessionName } : {}),
    autoCompactionEnabled: session.autoCompactionEnabled,
    messageCount: session.messages.length,
    pendingMessageCount: session.pendingMessageCount,
  };
}

// Direct AgentSession tool-call starts retain a cumulative partial snapshot.
// Canvas keeps its delta reducer by dropping that transport-only field here.
function browserEvent(event: AgentSessionEvent): PiEvent {
  if (event.type !== 'message_update') return event as PiEvent;
  const raw = event.assistantMessageEvent as { type: string; partial?: { content?: unknown[] }; contentIndex?: number; [key: string]: unknown };
  const { partial: _partial, ...update } = raw;
  if (raw.type === 'toolcall_start') {
    const call = raw.partial?.content?.[raw.contentIndex ?? -1] as { type?: string; id?: string; name?: string } | undefined;
    if (call?.type === 'toolCall' && call.id && call.name) Object.assign(update, { id: call.id, toolName: call.name });
  }
  return { type: 'message_update', usage: (event.message as Extract<typeof event.message, { role: 'assistant' }>).usage, assistantMessageEvent: update } as PiEvent;
}

export class Conflict extends Error {}
export class Agent {
  view: Omit<Snapshot, 'history'>;
  private historyRevision: string = randomUUID();
  private active?: Run;
  private readonly background = new Map<string, Run>();
  private changing = false;
  private holdingTranscript = false;
  private readonly submitting = new WeakSet<Run>();
  private readonly sessions: Sessions;
  private readonly publish: (event: string, value: unknown) => void;
  private readonly customTools: ToolDefinition[];
  private readonly usage: CodexUsageService;

  constructor(sessions: Sessions, publish: (event: string, value: unknown) => void, options: { customTools?: ToolDefinition[] } = {}) {
    this.sessions = sessions;
    this.publish = publish;
    this.customTools = options.customTools ?? [];
    this.view = this.blank(sessions.cwd);
    this.usage = new CodexUsageService(lines => {
      this.view.usage = lines;
      this.publish('usage', lines);
    });
  }

  private blank(cwd: string): Omit<Snapshot, 'history'> {
    return { cwd, state: null, transcript: emptyTranscript(), runningSessions: [] };
  }
  snapshot(): Snapshot {
    const { messages, tools, ...history } = historyPage(this.view.transcript, this.historyRevision);
    return { ...this.view, history, transcript: { ...this.view.transcript, messages, tools }, runningSessions: this.runningSessions() };
  }
  private runningSessions() {
    const active = this.active?.view.transcript.busy && this.active.session.sessionFile ? [this.active.session.sessionFile] : [];
    return [...new Set([...active, ...this.background.keys()])];
  }
  private publishRuns() { this.publish('runs', this.runningSessions()); }
  history(sessionId: string, cursor: string): HistoryPage {
    if (this.changing || sessionId !== this.view.state?.sessionId || !cursor.startsWith(`${this.historyRevision}:`)) {
      throw new Conflict('The conversation changed. Reload it before loading earlier messages.');
    }
    const offset = cursor.slice(this.historyRevision.length + 1);
    if (!/^[1-9]\d*$/.test(offset)) throw new Error('Invalid history cursor.');
    return historyPage(this.view.transcript, this.historyRevision, Number(offset));
  }
  private error(error: unknown) {
    this.publish('notice', error instanceof Error ? error.message : String(error));
  }
  private applyEventState(run: Run, event: PiEvent) {
    if (!run.view.state) return;
    const state = run.view.state;
    if (event.type === 'session_info_changed') state.sessionName = event.name;
    if (event.type === 'thinking_level_changed') state.thinkingLevel = event.level;
    if (event.type === 'queue_update') state.pendingMessageCount = event.steering.length + event.followUp.length;
    if (event.type === 'compaction_start') state.isCompacting = true;
    if (event.type === 'compaction_end') state.isCompacting = false;
    state.isStreaming = run.view.transcript.busy;
  }
  private refreshState(run: Run, publish = run === this.active) {
    run.view.state = stateForBrowser(run.session);
    if (publish && !this.changing) this.publish('state', run.view.state);
  }
  private event(run: Run, native: AgentSessionEvent) {
    if (run.disposed) return;
    const event = browserEvent(native);
    if (event.type === 'agent_start') run.runPath = run.session.sessionFile;
    run.view.transcript = reduceTranscript(run.view.transcript, event);
    this.applyEventState(run, event);
    const isActive = run === this.active;
    if (isActive && !this.holdingTranscript) this.publish('pi', event);
    if (event.type === 'agent_start' || event.type === 'agent_settled' || event.type === 'compaction_start') this.publishRuns();
    if (event.type === 'agent_settled') {
      const path = run.runPath ?? run.session.sessionFile;
      void this.complete(path).catch(error => this.error(error));
      run.runPath = undefined;
      this.refreshState(run, isActive);
      if (isActive) {
        void this.usage.refresh();
        this.publish('sessions-changed', null);
      } else {
        const backgroundPath = [...this.background.entries()].find(([, value]) => value === run)?.[0];
        if (backgroundPath) {
          this.background.delete(backgroundPath);
          this.publishRuns();
          void this.disposeRun(run).catch(error => this.error(error));
          this.publish('sessions-changed', null);
        }
      }
    }
    if (event.type === 'session_info_changed' || (event.type === 'message_end' && event.message.role === 'user')) this.publish('sessions-changed', null);
  }
  private async complete(path?: string) {
    if (!path) return;
    const next = await this.sessions.metadata.update(m => {
      const old = m.sessionActivity?.[path];
      return { ...m, sessionActivity: { ...m.sessionActivity, [path]: { completed: Math.max(Date.now(), (old?.completed ?? 0) + 1), read: old?.read ?? 0 } } };
    });
    this.publish('metadata', next);
  }
  async markRead(path: string, completed: number) {
    if (!Number.isSafeInteger(completed) || completed < 1) throw new Error('Invalid completion receipt.');
    const next = await this.sessions.metadata.update(m => {
      const old = m.sessionActivity?.[path];
      if (!old || old.completed !== completed || old.read >= completed) return m;
      return { ...m, sessionActivity: { ...m.sessionActivity, [path]: { ...old, read: completed } } };
    });
    this.publish('metadata', next);
    return next;
  }

  private async makeRun(cwd: string, manager: SessionManager): Promise<Run> {
    const agentDir = getAgentDir();
    const settingsManager = SettingsManager.create(cwd, agentDir);
    // Canvas deliberately keeps Pi's agent/session/tool SDK, but does not load
    // arbitrary Pi extensions into this long-lived web-server process.
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true });
    await resourceLoader.reload();
    const { session } = await createAgentSession({ cwd, agentDir, settingsManager, resourceLoader, sessionManager: manager, customTools: this.customTools });
    const run: Run = { session, cwd, view: this.blank(cwd), historyRevision: randomUUID(), unsubscribe: () => {}, disposed: false };
    run.unsubscribe = session.subscribe(event => this.event(run, event));
    this.loadHistory(run);
    return run;
  }
  private loadHistory(run: Run) {
    const state = stateForBrowser(run.session);
    const messages = historyMessages(run.cwd, { sessionId: state.sessionId }, run.session.sessionManager.getEntries(), run.session.sessionManager.getLeafId());
    const base = emptyTranscript(messages);
    run.view = { cwd: run.cwd, state, transcript: { ...base, busy: run.session.isStreaming || run.session.isCompacting,
      activity: run.session.isCompacting ? 'Compacting context' : run.session.isStreaming ? 'Working' : '',
      ...(run.session.isStreaming || run.session.isCompacting ? { runStartedAt: Date.now() } : {}) }, runningSessions: [] };
    run.historyRevision = randomUUID();
  }
  private activate(run: Run) {
    this.active = run;
    this.view = run.view;
    this.historyRevision = run.historyRevision;
    this.usage.setSession(run.session);
  }
  private detachRunning() {
    const run = this.active, path = run?.session.sessionFile;
    if (!run || !path || !run.view.transcript.busy) throw new Conflict('The active session is not running.');
    this.background.set(path, run);
    this.active = undefined;
    this.publishRuns();
  }
  private async disposeRun(run: Run, abort = false) {
    if (run.disposed) return;
    run.disposed = true;
    try { if (abort || !run.session.isIdle) await run.session.abort(); }
    catch (error) { if (!abort) throw error; }
    finally {
      run.unsubscribe();
      run.session.dispose();
      await run.session.modelRuntime.settleCredentialWrites();
    }
  }
  private async retireActive() {
    const run = this.active;
    this.active = undefined;
    if (run) await this.disposeRun(run);
  }
  private finishChange() {
    this.changing = false; this.holdingTranscript = false;
    this.publish('snapshot', this.snapshot());
  }
  private async rememberActive() {
    const path = this.active?.session.sessionFile;
    if (!path) return;
    const next = await this.sessions.metadata.update(value => ({ ...value, lastSession: path }));
    this.publish('metadata', next);
  }

  async open(options: { path?: string; cwd?: string }) {
    if (this.changing) throw new Conflict('A session change is already in progress.');
    if (this.active && this.submitting.has(this.active)) throw new Conflict('Wait for the submitted prompt to be accepted before switching.');
    if (options.path && options.path === this.active?.session.sessionFile) return { cwd: this.view.cwd, state: this.view.state };
    this.changing = true; this.holdingTranscript = true;
    try {
      if (options.path) {
        const target = await this.sessions.requireKnown(options.path);
        const cwd = await realpath(expandPath(target.cwd || this.sessions.cwd));
        if (!(await stat(cwd)).isDirectory()) throw new Error('Session working directory is not a directory.');
        const existing = this.background.get(target.path);
        if (this.active?.view.transcript.busy) this.detachRunning();
        else await this.retireActive();
        if (existing) {
          this.background.delete(target.path);
          this.activate(existing);
        } else {
          this.activate(await this.makeRun(cwd, SessionManager.open(target.path, undefined, cwd)));
        }
      } else {
        const cwd = await realpath(expandPath(options.cwd || this.sessions.cwd));
        if (!(await stat(cwd)).isDirectory()) throw new Error('Working directory is not a directory.');
        await this.sessions.rememberDirectory(cwd);
        if (this.active?.view.transcript.busy) this.detachRunning();
        else await this.retireActive();
        this.activate(await this.makeRun(cwd, SessionManager.create(cwd, this.sessions.configuredDirectory(cwd))));
      }
      await this.rememberActive();
      this.publish('sessions-changed', null);
      return { cwd: this.view.cwd, state: this.view.state };
    } finally { this.finishChange(); }
  }

  private async submit(run: Run, command: Extract<CanvasCommand, { type: 'prompt' }>) {
    this.submitting.add(run);
    let resolveAccepted!: (value: { disposition: string }) => void;
    let rejectAccepted!: (reason: unknown) => void;
    let accepted = false;
    const acceptedResult = new Promise<{ disposition: string }>((resolve, reject) => { resolveAccepted = resolve; rejectAccepted = reject; });
    void run.session.prompt(command.message, {
      ...(command.images?.length ? { images: command.images } : {}),
      ...(command.streamingBehavior ? { streamingBehavior: command.streamingBehavior } : {}),
      preflightResult: disposition => {
        accepted = true;
        this.submitting.delete(run);
        resolveAccepted({ disposition });
      },
    }).catch(error => {
      if (!accepted) { this.submitting.delete(run); rejectAccepted(error); }
      else this.error(error);
    });
    return acceptedResult;
  }
  private async recordContexts(run: Run, message: string) {
    const additions = inferredContexts(message), path = run.session.sessionFile;
    if (!path || !additions.length) return;
    const next = await this.sessions.metadata.update(m => ({ ...m, sessionContexts: {
      ...m.sessionContexts, [path]: mergeContexts(m.sessionContexts[path], additions),
    } }));
    this.publish('metadata', next);
  }
  async command(sessionId: string, command: CanvasCommand) {
    if (this.changing) throw new Conflict('Wait for the session change to finish.');
    const run = this.active;
    if (!run || run.disposed) throw new Conflict('Pi is not running. Resume or create a session.');
    if (run.session.sessionId !== sessionId) throw new Conflict('The active session changed in another tab. Please try again.');
    if (command.type === 'prompt' && command.images?.length && run.session.model?.input && !run.session.model.input.includes('image')) throw new Conflict('This model does not accept images. Choose an image-capable model first.');
    if (command.type === 'prompt') {
      if (this.submitting.has(run)) throw new Conflict('A prompt is already being submitted.');
      const result = await this.submit(run, command);
      await this.recordContexts(run, command.message);
      return result;
    }
    switch (command.type) {
      case 'abort':
        run.session.clearQueue();
        await run.session.abort();
        return;
      case 'get_available_models':
        return { models: run.session.modelRuntime.getAvailableSnapshot().map(modelForBrowser) };
      case 'get_available_thinking_levels':
        return { levels: run.session.getAvailableThinkingLevels() };
      case 'set_model': {
        const model = run.session.modelRuntime.getAvailableSnapshot().find(value => value.provider === command.provider && value.id === command.modelId);
        if (!model) throw new Error(`Model not found: ${command.provider}/${command.modelId}`);
        await run.session.setModel(model);
        this.refreshState(run);
        void this.usage.refresh();
        return modelForBrowser(model);
      }
      case 'set_thinking_level':
        run.session.setThinkingLevel(command.level);
        this.refreshState(run);
        return;
      default:
        throw new Error('Unsupported browser command.');
    }
  }

  async dequeue(sessionId: string) {
    if (this.changing) throw new Conflict('Wait for the session change to finish.');
    const run = this.active;
    if (!run || run.session.sessionId !== sessionId) throw new Conflict('The active session changed in another tab. Please try again.');
    const cleared = run.session.clearQueue();
    return { message: [...cleared.steering, ...cleared.followUp].join('\n\n') };
  }

  async rewrite(sessionId: string, revision: string, position: number, replacement: string) {
    const run = this.active;
    if (this.changing || run?.view.transcript.busy || run?.session.isCompacting || (run && this.submitting.has(run))) throw new Conflict('Finish or interrupt the current response before rewriting a message.');
    if (!run || run.session.sessionId !== sessionId || revision !== this.historyRevision) throw new Conflict('The conversation changed. Reopen it before rewriting.');
    if (!Number.isSafeInteger(position) || position < 0 || typeof replacement !== 'string' || !replacement.trim() || replacement.length > 1024 * 1024) throw new Error('Invalid message replacement.');
    const expected = visibleMessages(this.view.transcript.messages)[position];
    if (!expected) throw new Error('Message no longer exists.');
    if (expected.role !== 'user') throw new Error('Only your messages can be rewritten.');
    const sourcePath = run.session.sessionFile, cwd = run.cwd, oldName = run.session.sessionName;
    if (!sourcePath) throw new Error('This session has not been saved yet. Send a message before editing it.');
    this.changing = true; this.holdingTranscript = true;
    try {
      // Branch a fresh manager, never the active runtime's manager. Native
      // createBranchedSession mutates its receiver, and a failed replacement
      // must leave the currently visible session intact.
      const sourceManager = SessionManager.open(sourcePath, run.session.sessionManager.getSessionDir(), cwd);
      const messages = historyMessages(cwd, { sessionId: run.session.sessionId }, sourceManager.getEntries(), sourceManager.getLeafId());
      const selected = visibleMessages(messages)[position];
      if (!selected || selected.role !== 'user' || selected.timestamp !== expected.timestamp || !selected.entryId) throw new Conflict('The conversation changed. Reopen it before rewriting.');
      const entry = sourceManager.getEntry(selected.entryId);
      if (!entry || entry.type !== 'message' || entry.message.role !== 'user') throw new Error('This message is not saved yet.');
      let branchManager: SessionManager;
      if (entry.parentId) {
        const branch = sourceManager.createBranchedSession(entry.parentId);
        if (!branch) throw new Error('Failed to create an edited branch.');
        // This can defer writing an empty prefix, so retain the manager with
        // its in-memory parentSession header until the replacement persists.
        branchManager = sourceManager;
      } else {
        branchManager = SessionManager.create(cwd, sourceManager.getSessionDir());
        branchManager.newSession({ parentSession: sourcePath });
      }
      await this.retireActive();
      const branch = await this.makeRun(cwd, branchManager);
      this.activate(branch);
      branch.session.setSessionName(`${oldName || 'Conversation'} · edited`);
      this.refreshState(branch, false);
      // The browser must see the new branch before its first streamed delta.
      this.holdingTranscript = false;
      this.publish('snapshot', this.snapshot());
      const images = typeof selected.content === 'string' ? [] : selected.content.filter(block => block.type === 'image');
      await this.submit(branch, { type: 'prompt', message: replacement, ...(images.length ? { images } : {}) });
      await this.recordContexts(branch, replacement);
      const path = branch.session.sessionFile;
      if (path) {
        const next = await this.sessions.metadata.update(m => ({ ...m, sessionGroups: { ...m.sessionGroups, [path]: m.sessionGroups[sourcePath] ?? UNSORTED } }));
        this.publish('metadata', next);
      }
      this.publish('sessions-changed', null);
      return { cwd: this.view.cwd, state: this.view.state };
    } finally { this.finishChange(); }
  }

  async rename(path: string, name: string) {
    if (this.changing) throw new Conflict('Wait for the session change to finish.');
    if (!name.trim()) throw new Error('Session name cannot be empty.');
    const active = this.active;
    if (active?.session.sessionFile === path) {
      active.session.setSessionName(name);
      this.refreshState(active);
    } else {
      await this.sessions.requireKnown(path);
      SessionManager.open(path).appendSessionInfo(name);
    }
    this.publish('sessions-changed', null);
  }

  async stop() {
    this.usage.stop();
    const runs = [...new Set([this.active, ...this.background.values()].filter((run): run is Run => !!run))];
    this.active = undefined; this.background.clear();
    await Promise.all(runs.map(run => this.disposeRun(run, true).catch(error => this.error(error))));
  }
}
