import { realpath, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { SessionManager, type RpcCommand, type RpcExtensionUIResponse, type RpcSessionState } from '@earendil-works/pi-coding-agent';
import { emptyTranscript, reduceTranscript, type Snapshot, type HistoryPage, type SessionState, type Model } from '../shared.ts';
import { PiProcess, type RpcEvent } from './rpc.ts';
import { historyPage } from './history.ts';
import { expandPath, historyMessages, Sessions } from './sessions.ts';

function modelForBrowser(model: NonNullable<RpcSessionState['model']>): Model {
  return { id: model.id, provider: model.provider, name: model.name };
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
      this.publish('extension', event);
      return;
    }
    if (event.type === 'extension_error') { this.error(event.error); return; }
    this.view.transcript = reduceTranscript(this.view.transcript, event);
    if (this.view.state) {
      if (event.type === 'session_info_changed') this.view.state.sessionName = event.name;
      if (event.type === 'thinking_level_changed') this.view.state.thinkingLevel = event.level;
      if (event.type === 'compaction_start') this.view.state.isCompacting = true;
      if (event.type === 'compaction_end') this.view.state.isCompacting = false;
      this.view.state.isStreaming = this.view.transcript.busy;
    }
    this.publish('pi', event);
    if (event.type === 'agent_settled') {
      void this.refreshState().catch(error => this.error(error));
      this.publish('sessions-changed', null);
    }
    if (event.type === 'session_info_changed' || (event.type === 'message_end' && event.message.role === 'user')) this.publish('sessions-changed', null);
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
    this.failed = false;
    const rpc = new PiProcess({
      cwd, args: path ? ['--session', path] : [],
      onEvent: event => { if (this.rpc === rpc) this.event(event); },
      onExit: error => {
        if (this.rpc !== rpc) return;
        this.failed = true;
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
    const state = await rpc.request({ type: 'get_state' });
    if (this.rpc !== rpc || this.changing) return;
    if (history || state.sessionId !== this.view.state?.sessionId) {
      // An extension may itself switch sessions. Re-read the native branch in that case.
      const cwd = state.sessionFile && existsSync(state.sessionFile) ? SessionManager.open(state.sessionFile).getCwd() : this.view.cwd;
      await this.loadHistory(cwd);
    } else {
      this.view.state = stateForBrowser(state);
      this.publish('state', this.view.state);
    }
  }
  private async loadHistory(cwd: string) {
    const previousSessionId = this.view.state?.sessionId;
    const state = await this.rpc!.request({ type: 'get_state' }, 0, state => { this.view.state = stateForBrowser(state); });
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
    this.changing = true;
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
    } finally {
      this.changing = false;
      this.publish('snapshot', this.snapshot());
    }
  }

  async command(sessionId: string, command: RpcCommand) {
    if (this.changing) throw new Conflict('Wait for the session change to finish.');
    if (!this.rpc || this.failed) throw new Conflict('Pi is not running. Resume or create a session.');
    if (this.view.state?.sessionId !== sessionId) throw new Conflict('The active session changed in another tab. Please try again.');
    if (command.type === 'abort') {
      await this.cancelDialogs();
      await this.rpc.request({ type: 'clear_queue' });
    }
    const result = await this.rpc.request(command, command.type === 'prompt' ? 0 : 30_000);
    // Some extension commands handle input without starting a run (no agent_settled).
    if (command.type === 'prompt' && (result as { disposition?: string })?.disposition === 'handled') {
      await this.refreshState(true);
    }
    if (command.type === 'set_model' || command.type === 'set_thinking_level' || command.type === 'set_session_name') await this.refreshState();
    if (command.type === 'get_available_models') {
      return { models: (result as { models: NonNullable<RpcSessionState['model']>[] }).models.map(modelForBrowser) };
    }
    if (command.type === 'set_model') return modelForBrowser(result as NonNullable<RpcSessionState['model']>);
    return result;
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
    } finally { this.changing = false; }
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
