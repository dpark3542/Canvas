import { realpath, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { SessionManager, type RpcCommand, type RpcExtensionUIResponse, type RpcSessionState, type RpcExtensionUIRequest } from '@earendil-works/pi-coding-agent';
import { emptyTranscript, reduceTranscript, visibleMessages, type Snapshot, type HistoryPage, type SessionState, type Model } from '../shared.ts';
import { UNSORTED } from '../folders.ts';
import { rewriteClonedSession } from './rewrite.ts';
import { PiProcess, type RpcEvent } from './rpc.ts';
import { historyPage } from './history.ts';
import { expandPath, historyMessages, Sessions } from './sessions.ts';

function modelForBrowser(model: NonNullable<RpcSessionState['model']>): Model {
  return { id: model.id, provider: model.provider, name: model.name, input: model.input };
}
function stateForBrowser(state: RpcSessionState): SessionState {
  return { ...state, model: state.model ? modelForBrowser(state.model) : undefined };
}

export class Conflict extends Error {}
export class Agent {
  view: Omit<Snapshot, 'history'>;
  private historyRevision = randomUUID();
  private rpc?: PiProcess;
  private failed = false;
  private changing = false;
  private holdingTranscript = false;
  private submitting = new WeakSet<PiProcess>();
  private sessionBound = false;
  private runPath?: string;
  private editorText?: Extract<RpcExtensionUIRequest, { method: 'set_editor_text' }>;
  private dialogTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private sessions: Sessions;
  private publish: (event: string, value: unknown) => void;

  constructor(sessions: Sessions, publish: (event: string, value: unknown) => void) {
    this.sessions = sessions;
    this.publish = publish;
    this.view = this.blank(sessions.cwd);
  }
  private blank(cwd: string): Omit<Snapshot, 'history'> {
    return { cwd, state: null, transcript: emptyTranscript(), dialogs: [], statuses: {}, widgets: {} };
  }
  snapshot(): Snapshot {
    const { messages, tools, ...history } = historyPage(this.view.transcript, this.historyRevision);
    return { ...this.view, history, transcript: { ...this.view.transcript, messages, tools } };
  }
  history(sessionId: string, cursor: string): HistoryPage {
    if (this.changing || sessionId !== this.view.state?.sessionId || !cursor.startsWith(`${this.historyRevision}:`)) {
      throw new Conflict('The conversation changed. Reload it before loading earlier messages.');
    }
    const offset = cursor.slice(this.historyRevision.length + 1);
    if (!/^[1-9]\d*$/.test(offset)) throw new Error('Invalid history cursor.');
    return historyPage(this.view.transcript, this.historyRevision, Number(offset));
  }
  private clearDialogs() {
    for (const timer of this.dialogTimers.values()) clearTimeout(timer);
    this.dialogTimers.clear();
    this.view.dialogs = [];
  }
  private error(error: unknown) {
    this.publish('notice', error instanceof Error ? error.message : String(error));
  }
  private flushEditor() {
    if (!this.editorText) return;
    this.publish('extension', { ...this.editorText, sessionId: this.view.state?.sessionId });
    this.editorText = undefined;
  }
  private finishChange() {
    this.changing = false; this.holdingTranscript = false;
    this.sessionBound = !!this.view.state;
    if (this.view.transcript.busy && !this.runPath) this.runPath = this.view.state?.sessionFile;
    this.publish('snapshot', this.snapshot());
    this.flushEditor();
  }
  private event(event: RpcEvent) {
    if (event.type === 'extension_ui_request') {
      switch (event.method) {
        case 'select': case 'confirm': case 'input': case 'editor': {
          this.view.dialogs = [...this.view.dialogs, event];
          if ('timeout' in event && event.timeout) {
            this.dialogTimers.set(event.id, setTimeout(() => this.removeDialog(event.id), event.timeout));
          }
          break;
        }
        case 'setStatus':
          if (event.statusText) this.view.statuses[event.statusKey] = event.statusText;
          else delete this.view.statuses[event.statusKey];
          break;
        case 'setWidget':
          if (event.widgetLines) this.view.widgets[event.widgetKey] = event.widgetLines;
          else delete this.view.widgets[event.widgetKey];
          break;
      }
      if (event.method === 'set_editor_text') {
        this.editorText = event;
        if (!this.changing && !(this.rpc && this.submitting.has(this.rpc))) this.flushEditor();
      } else this.publish('extension', event);
      return;
    }
    if (event.type === 'extension_error') { this.error(event.error); return; }
    if (event.type === 'agent_start') this.runPath = this.sessionBound ? this.view.state?.sessionFile : undefined;
    this.view.transcript = reduceTranscript(this.view.transcript, event);
    if (this.view.state) {
      if (event.type === 'session_info_changed') this.view.state.sessionName = event.name;
      if (event.type === 'thinking_level_changed') this.view.state.thinkingLevel = event.level;
      if (event.type === 'queue_update') this.view.state.pendingMessageCount = event.steering.length + event.followUp.length;
      if (event.type === 'compaction_start') this.view.state.isCompacting = true;
      if (event.type === 'compaction_end') this.view.state.isCompacting = false;
      this.view.state.isStreaming = this.view.transcript.busy;
    }
    // A fork/switch must publish its new session snapshot before any transcript
    // deltas can enter the browser's outgoing conversation.
    if (!this.holdingTranscript) this.publish('pi', event);
    if (event.type === 'agent_settled') {
      void this.complete(this.runPath).catch(error => this.error(error));
      this.runPath = undefined;
      void this.refreshState().catch(error => this.error(error));
      this.publish('sessions-changed', null);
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
  private removeDialog(id: string) {
    clearTimeout(this.dialogTimers.get(id));
    this.dialogTimers.delete(id);
    this.view.dialogs = this.view.dialogs.filter(d => d.id !== id);
    this.publish('dialogs', this.view.dialogs);
  }
  async respond(response: RpcExtensionUIResponse) {
    if (!this.rpc || !this.view.dialogs.some(d => d.id === response.id)) return;
    const dialog = this.view.dialogs.find(d => d.id === response.id)!;
    if ('value' in response && dialog.method === 'select' && !dialog.options.includes(response.value)) throw new Error('Invalid selection.');
    await this.rpc.write(response);
    this.removeDialog(response.id);
  }
  private async cancelDialogs() {
    for (const dialog of [...this.view.dialogs]) await this.respond({ type: 'extension_ui_response', id: dialog.id, cancelled: true });
  }
  private async start(cwd: string, path?: string) {
    this.clearDialogs();
    this.view = this.blank(cwd);
    this.sessionBound = false; this.runPath = undefined; this.editorText = undefined;
    this.failed = false;
    const rpc = new PiProcess({
      cwd, args: path ? ['--session', path] : [],
      onEvent: event => { if (this.rpc === rpc) this.event(event); },
      onExit: error => {
        if (this.rpc !== rpc) return;
        this.failed = true;
        if (this.view.transcript.busy) void this.complete(this.runPath).catch(completionError => this.error(completionError));
        this.view.transcript = { ...this.view.transcript, busy: false, activity: '' };
        if (this.view.state) this.view.state = { ...this.view.state, isStreaming: false, isCompacting: false };
        this.view.error = error.message;
        this.clearDialogs();
        this.publish('snapshot', this.snapshot());
      },
    });
    this.rpc = rpc;
    // session_start extensions may ask for user input before get_state is handled.
    await this.loadHistory(cwd);
  }
  private async refreshState(history = false) {
    const rpc = this.rpc;
    if (!rpc || this.changing || this.failed) return;
    const state = await rpc.request({ type: 'get_state' }, 30_000, state => {
      // Apply before later queue_update records in this same stdout chunk.
      if (!history && this.rpc === rpc && !this.changing && state.sessionId === this.view.state?.sessionId) {
        this.view.state = stateForBrowser(state);
        this.publish('state', this.view.state);
      }
    });
    if (this.rpc !== rpc || this.changing) return;
    if (history || state.sessionId !== this.view.state?.sessionId) {
      // An extension may itself switch sessions. Re-read the native branch in that case.
      const cwd = state.sessionFile && existsSync(state.sessionFile) ? SessionManager.open(state.sessionFile).getCwd() : this.view.cwd;
      await this.loadHistory(cwd);
    }
  }
  private async loadHistory(cwd: string) {
    const previousSessionId = this.view.state?.sessionId;
    const state = await this.rpc!.request({ type: 'get_state' }, 0, state => {
      this.view.state = stateForBrowser(state); this.sessionBound = true;
      if (state.isStreaming && !this.runPath) this.runPath = state.sessionFile;
    });
    await this.rpc!.request({ type: 'get_entries' }, 30_000, ({ entries, leafId }) => {
      // Apply at the response's exact JSONL position, before later records in the same chunk.
      // An extension can start streaming on session_start, before this initial snapshot.
      const live = this.view.transcript;
      const messages = historyMessages(cwd, state, entries, leafId);
      messages.push(...live.messages.filter(m => m.role === 'assistant' && m.stopReason === 'pending'));
      const base = emptyTranscript(messages);
      const ids = messages.flatMap(m => m.role === 'assistant' ? m.content.filter(b => b?.type === 'toolCall').map(b => b.id) : []);
      const extras = Object.fromEntries(Object.entries(live.tools).filter(([key, tool]) =>
        (previousSessionId === state.sessionId || tool.running) && ids.some(id => key === id || key.startsWith(id + '/'))));
      const tools = { ...extras };
      // Stored results are authoritative. Tool IDs can be reused in another session.
      for (const [id, tool] of Object.entries(base.tools)) tools[id] = { ...tools[id], ...tool };
      const pendingIds = messages.flatMap(m => m.role === 'assistant' && m.stopReason === 'pending' ? m.content.filter(b => b?.type === 'toolCall').map(b => b.id) : []);
      this.view.cwd = cwd;
      const busy = !!(this.view.state?.isStreaming || this.view.state?.isCompacting);
      this.view.transcript = { ...base, tools, argumentText: Object.fromEntries(Object.entries(live.argumentText).filter(([id]) => pendingIds.includes(id))),
        busy, activity: previousSessionId === state.sessionId || busy ? live.activity : '' };
      this.historyRevision = randomUUID();
    });
    if (!this.changing) this.publish('snapshot', this.snapshot());
    if (state.sessionFile) await this.sessions.metadata.update(m => ({ ...m, lastSession: state.sessionFile }));
    this.publish('sessions-changed', null);
  }

  async open(options: { path?: string; cwd?: string }) {
    if (this.changing) throw new Conflict('A session change is already in progress.');
    if (this.rpc && this.submitting.has(this.rpc)) throw new Conflict('Wait for the submitted prompt to be accepted before switching.');
    this.changing = true; this.holdingTranscript = true;
    try {
      if (options.path) {
        const target = await this.sessions.requireKnown(options.path);
        const cwd = await realpath(expandPath(target.cwd || this.sessions.cwd));
        if (!(await stat(cwd)).isDirectory()) throw new Error('Session working directory is not a directory.');
        if (!this.rpc || this.failed) {
          await this.rpc?.stop();
          await this.start(cwd, target.path);
        } else {
          const oldStatuses = this.view.statuses, oldWidgets = this.view.widgets;
          this.view.statuses = {}; this.view.widgets = {};
          this.sessionBound = false;
          const result = await this.rpc.request({ type: 'switch_session', sessionPath: target.path }, 0);
          if (result.cancelled) {
            this.view.statuses = { ...oldStatuses, ...this.view.statuses };
            this.view.widgets = { ...oldWidgets, ...this.view.widgets };
            throw new Conflict('An extension cancelled switching sessions.');
          }
          this.clearDialogs();
          await this.loadHistory(cwd);
        }
      } else {
        const cwd = await realpath(expandPath(options.cwd || this.sessions.cwd));
        if (!(await stat(cwd)).isDirectory()) throw new Error('Working directory is not a directory.');
        await this.sessions.rememberDirectory(cwd);
        if (this.rpc && !this.failed) {
          // Let native session_before_switch handlers veto even a cross-workspace new session.
          const oldStatuses = this.view.statuses, oldWidgets = this.view.widgets;
          this.view.statuses = {}; this.view.widgets = {};
          this.sessionBound = false;
          const result = await this.rpc.request({ type: 'new_session' }, 0);
          if (result.cancelled) {
            this.view.statuses = { ...oldStatuses, ...this.view.statuses };
            this.view.widgets = { ...oldWidgets, ...this.view.widgets };
            throw new Conflict('An extension cancelled creating a session.');
          }
        }
        if (this.rpc && !this.failed && cwd === this.view.cwd) {
          this.clearDialogs();
          await this.loadHistory(cwd);
        } else {
          await this.cancelDialogs();
          await this.rpc?.stop();
          await this.start(cwd);
        }
      }
      // The ordered SSE snapshot carries history once; HTTP only acknowledges the switch.
      return { cwd: this.view.cwd, state: this.view.state };
    } finally { this.finishChange(); }
  }

  async command(sessionId: string, command: RpcCommand) {
    if (this.changing) throw new Conflict('Wait for the session change to finish.');
    if (!this.rpc || this.failed) throw new Conflict('Pi is not running. Resume or create a session.');
    if (this.view.state?.sessionId !== sessionId) throw new Conflict('The active session changed in another tab. Please try again.');
    if (command.type === 'prompt' && command.images?.length && this.view.state?.model?.input && !this.view.state.model.input.includes('image')) throw new Conflict('This model does not accept images. Choose an image-capable model first.');
    const rpc = this.rpc;
    if (command.type === 'prompt' && this.submitting.has(rpc)) throw new Conflict('A prompt is already being submitted.');
    if (command.type === 'prompt') this.submitting.add(rpc);
    try {
      if (command.type === 'abort') { await this.cancelDialogs(); await rpc.request({ type: 'clear_queue' }); }
      const result = await rpc.request(command, command.type === 'prompt' ? 0 : 30_000);
      // Input hooks and image normalization can precede agent_start; keep this
      // brief submission reservation until native acceptance/history is applied.
      if (command.type === 'prompt' && (result as { disposition?: string })?.disposition === 'handled') await this.refreshState(true);
      if (command.type === 'set_model' || command.type === 'set_thinking_level' || command.type === 'set_session_name') await this.refreshState();
      if (command.type === 'get_available_models') return { models: (result as { models: NonNullable<RpcSessionState['model']>[] }).models.map(modelForBrowser) };
      if (command.type === 'set_model') return modelForBrowser(result as NonNullable<RpcSessionState['model']>);
      return result;
    } finally {
      if (command.type === 'prompt') this.submitting.delete(rpc);
      if (!this.changing) this.flushEditor();
    }
  }

  async rewrite(sessionId: string, revision: string, position: number, replacement: string, toolCallId?: string) {
    if (this.changing || this.view.transcript.busy || this.view.state?.isCompacting || (this.rpc && this.submitting.has(this.rpc))) throw new Conflict('Finish or interrupt the current response before rewriting a message.');
    if (!this.rpc || this.failed || this.view.state?.sessionId !== sessionId || revision !== this.historyRevision) throw new Conflict('The conversation changed. Reopen it before rewriting.');
    if (!Number.isSafeInteger(position) || position < 0 || typeof replacement !== 'string' || !replacement.trim() || replacement.length > 1024 * 1024) throw new Error('Invalid message replacement.');
    const expected = visibleMessages(this.view.transcript.messages)[position];
    if (!expected) throw new Error('Message no longer exists.');
    const sourcePath = this.view.state.sessionFile!;
    const cwd = this.view.cwd;
    const oldName = this.view.state.sessionName;
    this.changing = true; this.holdingTranscript = true;
    try {
      const { entries, leafId } = await this.rpc.request({ type: 'get_entries' });
      if (this.view.transcript.busy) throw new Conflict('A response started. Interrupt it before rewriting.');
      const messages = historyMessages(cwd, this.view.state!, entries, leafId);
      let selected = visibleMessages(messages)[position];
      if (!selected || selected.role !== expected.role || selected.timestamp !== expected.timestamp) throw new Conflict('The conversation changed. Reopen it before rewriting.');
      if (toolCallId) {
        if (selected.role !== 'assistant' || !selected.content.some(b => b.type === 'toolCall' && b.id === toolCallId)) throw new Error('Unknown tool result.');
        const owner = messages.indexOf(selected);
        const rest = messages.slice(owner + 1);
        const boundary = rest.findIndex(m => m.role === 'assistant' || m.role === 'user');
        selected = rest.slice(0, boundary < 0 ? undefined : boundary).find(m => m.role === 'toolResult' && m.toolCallId === toolCallId)!;
        if (!selected) throw new Error('This tool result has not been retained.');
      }
      const target = entries.find(e => e.id === selected.entryId);
      if (!target) throw new Error('This message is not saved yet.');
      if (selected.role === 'user') {
        this.sessionBound = false;
        const result = await this.rpc.request({ type: 'fork', entryId: target.id }, 0);
        if (result.cancelled) throw new Conflict('An extension cancelled creating the edited branch.');
        await this.loadHistory(cwd);
        await this.rpc.request({ type: 'set_session_name', name: `${oldName || 'Conversation'} · edited` });
        const images = typeof selected.content === 'string' ? [] : selected.content.filter(b => b.type === 'image');
        await this.rpc.request({ type: 'prompt', message: replacement, ...(images.length ? { images } : {}) }, 0);
      } else {
        this.sessionBound = false;
        const result = await this.rpc.request({ type: 'clone' }, 0);
        if (result.cancelled) throw new Conflict('An extension cancelled creating the edited branch.');
        await this.loadHistory(cwd);
        if (this.view.transcript.busy) throw new Conflict('An extension started work in the cloned session. Interrupt it before editing.');
        const copy = this.view.state!.sessionFile!;
        const writer = this.rpc;
        this.rpc = undefined;
        await writer.stop();
        rewriteClonedSession(copy, sourcePath, target.id, replacement);
        await this.start(cwd, copy);
      }
      const path = this.view.state!.sessionFile!;
      const next = await this.sessions.metadata.update(m => ({ ...m, sessionGroups: { ...m.sessionGroups, [path]: m.sessionGroups[sourcePath] ?? UNSORTED } }));
      this.publish('metadata', next);
      this.publish('sessions-changed', null);
      return { cwd: this.view.cwd, state: this.view.state };
    } catch (error) {
      if (!this.rpc) await this.start(cwd, sourcePath).catch(recoveryError => this.error(recoveryError));
      throw error;
    } finally { this.finishChange(); }
  }

  async rename(path: string, name: string) {
    if (this.changing) throw new Conflict('Wait for the session change to finish.');
    if (!name.trim()) throw new Error('Session name cannot be empty.');
    this.changing = true;
    try {
      if (path === this.view.state?.sessionFile && this.rpc && !this.failed) {
        await this.rpc.request({ type: 'set_session_name', name });
      } else {
        await this.sessions.requireKnown(path);
        // Native append-only metadata, without loading an inactive extension runtime.
        SessionManager.open(path).appendSessionInfo(name);
      }
    } finally { this.changing = false; this.flushEditor(); }
    await this.refreshState();
    this.publish('sessions-changed', null);
  }

  async stop() {
    await this.cancelDialogs().catch(() => {});
    this.clearDialogs();
    await this.rpc?.stop();
    this.rpc = undefined;
    this.failed = false;
  }
}
