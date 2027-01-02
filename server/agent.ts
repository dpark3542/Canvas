import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { observeProgressCompletions, observeProgressStep, parseProgress, progressPlan, progressDelayMs, type ProgressObservation, type ProgressStepInterval } from '../progress.ts';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { basename, extname, relative, resolve, sep } from 'node:path';
import {
  annotatedPrompt, browserPreviewLimit, browserPreviewCacheBytes, effectiveReviewLevel, emptyTranscript, isThinkingLevel, messageText, reduceTranscript, visibleMessages,
  type Assistant, type AssistantMessageEvent, type CanvasCommand, type DisplayBlock, type HistoryPage, type ImageBlock, type SessionItem, type Message,
  type SessionPreview, type WarmSessionPreview, type Preferences, type Model, type NewChatOptions, type NewChatModel, type NewChatSettings, type CanvasAgentEvent, type PromptAnnotation, type PromptImage, type SessionState, type Snapshot, type PendingCommandWake, type TextBlock, type ThinkingLevel, type ToolCallBlock, type ToolExecution, type ToolGroupInfo, type Transcript, type UserMessage,
} from '../shared.ts';
import { suppressGoalNotification, type GoalAction, type ThreadGoal } from '../goals.ts';
import { folderAncestors, orderedSessions, UNSORTED } from '../folders.ts';
import { CanvasBackground } from './background.ts';
import { ExitNotifications, exitCallbackId, exitCallbackInput, exitSessionId, exitTool, exitToolResult, isExitCallback } from './exit-notifications.ts';
import { polishNote } from './note-worker.ts';
import { SessionPromptStore } from './session-prompts.ts';
import { promptBody } from './prompts.ts';
import { historyPage } from './history.ts';
import { expandPath, Sessions, validatePreferences, workingDirectory } from './sessions.ts';
import { boundedCodexRequest, CodexRpcError, type CodexNotification, type CodexRpc } from './codex.ts';
import { CodexUsageService } from './usage.ts';
import { moveCapabilities, type CapabilityTag } from '../capabilities.ts';
import { resolveCapabilities, restoreCapabilities } from './capabilities.ts';
import { IMAGE_BYTES, IMAGE_TOTAL_BYTES, promptImages, splitAnnotatedPrompt } from './input.ts';
import { attachmentType, importInlineAttachment, openCanvasAttachment } from './attachments.ts';
import { reviewResults, reviewSchema, reviewSnapshotLimit } from './review.ts';
import { extractOutputs, OutputStore } from './outputs.ts';
import { notificationPreview } from './notification-preview.ts';

// Codex 0.172+ does not register update_plan by default. Opt in for Canvas
// conversations, not the user's other clients or Canvas background workers.
// Codex 0.179 uses sequential-cutoff delivery by default: it drops summary
// deltas and forwards a section only when the provider reports it complete.
// Canvas needs the ordinary incremental summary stream for its live titles.
const progressToolConfig = { 'tools.update_plan.enabled': true, model_reasoning_summary: 'auto', 'features.concurrent_reasoning_summaries': false, 'features.step_model_switching': true };

// Keep protocol payloads deliberately structural. Codex app-server evolves rapidly;
// Canvas only reads fields it displays and leaves unknown fields owned by Codex.
type Native = Record<string, unknown>;
type ReviewModel = { id: string; provider: string; effort: ThinkingLevel };
type ReviewJob = { run: Run; pending: Map<string, { body: string; model: ReviewModel }>; generation: number; controller?: AbortController };
type NativeThread = Native & { id: string; cwd: string };
type NativeItem = Native & { id: string; type: string };
type NativeEntry = { turnId: string; item: NativeItem; startedAtMs?: number | null; completedAtMs?: number | null };
type NativeTurn = Native & { id: string; status?: string; error?: unknown; startedAt?: number | null; completedAt?: number | null };
type NativeModel = Native & { id: string; model?: string; displayName?: string; inputModalities?: unknown[]; supportedReasoningEfforts?: unknown[]; defaultReasoningEffort?: unknown };
type QueuedSubmission = Native & { id: string; input: unknown[]; clientUserMessageId?: string };

type ReasoningStream = Map<number, string>;
type LocalAssistant = { message: Assistant; sealed?: boolean; blocks: Map<string, number>; textBlocks: Map<string, number>; thinkingBlocks: Map<string, number>; reasoning: Map<string, ReasoningStream> };
type NextTurnSettings = { model?: Model; effort?: ThinkingLevel };
type LocalUser = { message: UserMessage; displayed: boolean };
type Run = {
  key: string;
  thread: NativeThread;
  cwd: string;
  view: Omit<Snapshot, 'history'>;
  historyRevision: string;
  historyOrigin: number;
  olderCursor?: string;
  paging?: Promise<void>;
  disposed: boolean;
  hydrating: boolean;
  deferred: CodexNotification[];
  modelId?: string;
  provider: string;
  effort: ThinkingLevel;
  name?: string;
  activeTurnId?: string;
  nativeDetached?: boolean;
  disconnectedTurnId?: string;
  progressTurn?: { id: string; started: number; requested?: boolean; observation?: ProgressObservation; stepIntervals?: ProgressStepInterval[]; block?: { assistant: LocalAssistant; index: number } };
  activeTurns: Set<string>;
  lifecycleRevision: number;
  idleObservation?: { revision: number; at: number };
  terminalErrors: Map<string, Native>;
  completedItems: Set<string>;
  replyPhases?: Map<string, string>;
  finishedTurns: Set<string>;
  assistants: Map<string, LocalAssistant[]>;
  assistantItems: Map<string, LocalAssistant>;
  submittingPromptEvents?: CodexNotification[];
  itemTurns: Map<string, string>;
  itemTimes: Map<string, number>;
  seenItems: Set<string>;
  toolsByItem: Map<string, { name: string; args: unknown; turnId: string }>;
  localUsers: Map<string, LocalUser>;
  queued: QueuedSubmission[];
  restoring: Set<string>;
  queueVersion: number;
  exitEpoch?: number;
  goalVersion: number;
  goalLoading?: boolean;
  awaitingQueuedTurn: boolean;
  queueWaitTimer?: ReturnType<typeof setTimeout>;
  preventQueueStart: boolean;
  settling: boolean;
  settledReplyPreview?: string;
  hasStarted: boolean;
  developerInstructions: string;
};



// Only observed native SleepItems qualify; an MCP tool or shell command named
// sleep is not proof that its execution is free of side effects.
type UpdateSleep = { threadId: string; key: string; turnId: string; itemIds: string[]; goal: ThreadGoal; deadline: number };
function sameUpdateSleep(a: UpdateSleep | undefined, b: UpdateSleep) {
  return !!a && a.turnId === b.turnId && a.deadline === b.deadline &&
    a.itemIds.length === b.itemIds.length && a.itemIds.every((id, index) => id === b.itemIds[index]);
}
type NativePage = { turns: NativeTurn[]; older?: string };
type WarmPage = { page: NativePage; preview?: SessionPreview };
type Preload = { item: SessionItem; expires?: number; preview?: SessionPreview; page?: NativePage; olderPages?: Map<string, NativePage>; olderReads?: Map<string, Promise<NativePage | undefined>>; bytes?: number; reading?: Promise<WarmPage | undefined> };
type OpeningNative = { id: string; notifications: CodexNotification[]; previewInvalidated?: boolean };
const preloadPerFolder = 12, preloadConcurrency = 2, preloadTurns = 20;
const preloadHistoryPages = 3;
const preloadMaxSessions = 64, preloadCacheBytes = 192 * 1024 * 1024;
const preloadTtl = 15 * 60_000, preloadRawBytes = 48 * 1024 * 1024, preloadPageBytes = 8 * 1024 * 1024;
const browserPreviewBytes = preloadPageBytes;

type ToolShape = { group?: ToolGroupInfo; name: string; args: unknown; output: string; details: unknown; status?: string; durationMs?: number; isError: boolean };

function record(value: unknown): Native | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Native : undefined;
}
function text(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined; }
function number(value: unknown): number | undefined { return typeof value === 'number' && Number.isFinite(value) ? value : undefined; }
function array(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function nativeItem(value: unknown): NativeItem | undefined {
  const item = record(value), id = item && text(item.id), type = item && text(item.type);
  return item && id && type ? item as NativeItem : undefined;
}
function nativeThread(value: unknown): NativeThread {
  const thread = record(value), id = thread && text(thread.id), cwd = thread && text(thread.cwd);
  if (!thread || !id || !cwd) throw new Error('Codex returned an invalid conversation.');
  return thread as NativeThread;
}
function nativeTurn(value: unknown): NativeTurn | undefined {
  const turn = record(value), id = turn && text(turn.id);
  return turn && id ? turn as NativeTurn : undefined;
}
function safeJson(value: unknown): string {
  try { return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item, 2); }
  catch { return String(value); }
}
function asThinking(value: unknown, fallback: ThinkingLevel = 'medium'): ThinkingLevel {
  return isThinkingLevel(value) ? value : fallback;
}
function statusStop(status: unknown): Assistant['stopReason'] {
  if (isActiveStatus(status)) return 'pending';
  if (status === 'interrupted') return 'aborted';
  if (status === 'failed') return 'error';
  return 'stop';
}
function isActiveStatus(status: unknown) { return status === 'inProgress' || status === 'active'; }
function isTerminalStatus(status: unknown) { return status === 'completed' || status === 'failed' || status === 'interrupted'; }
// Codex can normalize an in-progress history row to "interrupted" based
// solely on a stale live-status projection. It isn't proof of a turn ending.
function unrecordedInterruption(turn: NativeTurn) {
  return turn.status === 'interrupted' && number(turn.completedAt) === undefined &&
    number(turn.durationMs) === undefined && turn.error == null;
}
function confirmedHistoryTerminal(turn: NativeTurn, nativeIdle: boolean) {
  return isTerminalStatus(turn.status) && (!unrecordedInterruption(turn) || nativeIdle);
}
function isInactiveThreadStatus(status: unknown) { return status === 'idle' || status === 'notLoaded' || status === 'systemError'; }
function unavailablePagination(error: unknown) {
  return error instanceof Error && /method not found|unknown method|does not implement|unsupported method|invalid params|unknown variant|notLoaded/i.test(error.message);
}
// A timeout, invalid response or unavailable thread is not evidence that a
// goal is absent. Only an explicitly unsupported goal API is optional.
function unavailableGoalApi(error: unknown) {
  return error instanceof CodexRpcError && error.code === -32601 ||
    error instanceof Error && /method not found|unknown method|does not implement|unsupported method|goals feature is disabled/i.test(error.message);
}
function turnTime(value: unknown): number | undefined {
  const seconds = number(value);
  return seconds !== undefined && seconds > 0 && seconds * 1000 <= Date.now() + 1000 ? seconds * 1000 : undefined;
}
function itemTime(item: Native, fallback = Date.now()) {
  const value = number(item.startedAtMs) ?? number(item.completedAtMs);
  return value && value > 0 ? value : fallback;
}
function indexedReasoning(value: unknown) {
  return new Map(array(value).flatMap((part, index) => typeof part === 'string' ? [[index, part] as const] : []));
}
function orderedSummaries(parts: Map<number, string>) {
  return [...parts].sort(([a], [b]) => a - b).map(([, part]) => part).filter(part => part.trim());
}
function joinReasoning(parts: Map<number, string>) {
  return orderedSummaries(parts).join('\n\n');
}
function reasoningStream(item?: NativeItem): ReasoningStream {
  return indexedReasoning(item?.summary);
}
function thinkingText(item: NativeItem, streamed?: ReasoningStream): string {
  if (item.type === 'hookPrompt') {
    const fragments = array(item.fragments);
    if (fragments.length) return fragments.flatMap(fragment => {
      const prompt = text(record(fragment)?.text);
      return prompt ? [prompt] : [];
    }).join('\n\n');
    return text(item.text) ?? '';
  }
  if (item.type !== 'reasoning') return text(item.text) ?? safeJson(item.fragments ?? item);
  return joinReasoning(reasoningStream(item)) || (streamed && joinReasoning(streamed)) || '';
}

function isInside(directory: string, file: string) {
  const path = relative(directory, file);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !path.startsWith('../') && !path.startsWith('..\\'));
}

export class Conflict extends Error {}
// A transport loss after handing the prompt to Codex does not establish
// whether Codex actually admitted it. Never suggest an automatic retry.
export class PromptAdmissionUncertain extends Error {}

export class Agent {
  view: Omit<Snapshot, 'history'>;
  private historyRevision: string = randomUUID();
  private active?: Run;
  private readonly runs = new Map<string, Run>();
  private readonly background = new Map<string, Run>();
  private changing = false;
  private openingNative?: OpeningNative;
  private deleting?: string;
  private holdingTranscript = false;
  private readonly submitting = new WeakSet<Run>();
  private readonly nextTurnSettings = new Map<string, NextTurnSettings>();
  private readonly sessions: Sessions;
  private readonly publish: (event: string, value: unknown) => void;
  private readonly codex: CodexRpc;
  private readonly attachmentsDir: string;
  readonly outputs: OutputStore;
  private readonly promptStore: SessionPromptStore;
  private readonly textWorker: CanvasBackground;
  private readonly exitNotifications = new ExitNotifications();
  private readonly requestedInterrupts = new WeakMap<Run, Set<string>>();
  private readonly lifecycleChecks = new WeakSet<Run>();
  private nativeActivityRevision = 0;
  private readonly nativeSleeps = new WeakMap<Run, Map<string, number>>();
  private readonly updateSleeps = new Map<string, UpdateSleep>();
  private updateDrain = false;
  private recoveringSleep = false;
  private sleepRecoveryTimer?: ReturnType<typeof setInterval>;
  private get sleepJournal() { return resolve(this.attachmentsDir, '..', 'update-sleeps'); }
  private sleepFile(threadId: string) { return resolve(this.sleepJournal, Buffer.from(threadId).toString('base64url') + '.json'); }
  private transportEpoch = 0;
  private readonly lifecycleTimer: ReturnType<typeof setInterval>;
  private readonly exitChecks = new WeakSet<Run>();
  private readonly exitCheckAgain = new WeakSet<Run>();
  private readonly stopExitTool?: () => void;
  private readonly reviewJobs = new Map<string, ReviewJob>();
  private readonly reviewSettingChanges = new Map<string, object>();
  private readonly notificationPreviews = new Map<string, { completed: number; text: string }>();
  private readonly usage: CodexUsageService;
  private readonly stopPreloadWatch: () => void;
  private readonly preloads = new Map<string, Preload>();
  private readonly previousPreviews = new Map<string, Preload>();
  private readonly previewOwners = new Map<string, string>();
  private preloadActive = 0;
  private preloadTimer?: ReturnType<typeof setTimeout>;
  private preloadDisabled = false;
  private stopped = false;
  private readonly unsubscribeNotification: () => void;
  private readonly unsubscribeNotice: () => void;
  private readonly unsubscribeDisconnect: () => void;
  private models?: Model[];
  private modelNative = new Map<string, NativeModel>();
  private modelsLoading?: Promise<Model[]>;

  constructor(sessions: Sessions, codex: CodexRpc, publish: (event: string, value: unknown) => void, options: { attachmentsDir: string }) {
    this.sessions = sessions;
    this.codex = codex;
    this.publish = publish;
    this.attachmentsDir = options.attachmentsDir;
    this.outputs = new OutputStore(resolve(options.attachmentsDir, '..', 'outputs'));
    this.promptStore = new SessionPromptStore(resolve(options.attachmentsDir, '..', 'session-prompts'));
    this.textWorker = new CanvasBackground(codex);
    this.stopExitTool = codex.onExitTool?.(params => this.registerExit(text(params.threadId), params));
    this.view = this.blank(sessions.cwd);
    this.usage = new CodexUsageService(codex, lines => this.publish('usage', lines ?? null), sessions.cwd);
    this.unsubscribeNotification = codex.onNotification(notification => this.notification(notification));
    this.unsubscribeNotice = codex.onNotice(message => this.error(message));
    this.unsubscribeDisconnect = codex.onDisconnect(error => this.disconnected(error));
    this.stopPreloadWatch = sessions.watch(() => this.queuePreloads());
    this.lifecycleTimer = setInterval(() => {
      for (const run of this.runs.values()) {
        void this.reconcileLifecycle(run);
        if (run.view.goalUnavailable && !run.hydrating) void this.refreshGoal(run);
      }
    }, 5_000);
    this.lifecycleTimer.unref();
  }

  private samePreload(a: SessionItem, b: SessionItem) { return a.id === b.id && a.modified === b.modified && a.cwd === b.cwd; }

  private currentPreview(entries: Map<string, Preload>, target: SessionItem) {
    const entry = entries.get(target.path);
    if (entry && (entry.expires ?? Infinity) > Date.now() && this.samePreload(entry.item, target)) return entry.preview;
  }
  private rememberPreview(run: Run) {
    if (run.view.transcript.busy || run.disposed) return;
    const item = this.sessions.cached().find(value => value.path === run.key && value.id === run.thread.id);
    if (!item || this.sessions.metadata.get().archivedSessions?.includes(item.path)) return;
    const preview = this.makePreview(item, run.view.transcript, run.historyRevision);
    if (!preview) return;
    this.previousPreviews.delete(item.path);
    const entry = { item, expires: Date.now() + preloadTtl, preview, bytes: Buffer.byteLength(JSON.stringify(preview)) };
    this.previousPreviews.set(item.path, entry);
    this.shareBrowserPreview(entry);
    // Keep recently opened chats within the same bounded server cache.
    while (this.previousPreviews.size > browserPreviewLimit) this.previousPreviews.delete(this.previousPreviews.keys().next().value!);
    this.trimPreloads();
  }
  private browserPreview(entry: Preload): WarmSessionPreview | undefined {
    const { preview, item, expires } = entry;
    if (!preview || (expires ?? Infinity) <= Date.now() || Buffer.byteLength(JSON.stringify(preview)) > browserPreviewBytes) return;
    return { id: item.id, modified: item.modified, preview };
  }
  private rememberBrowserPreview(preview: WarmSessionPreview) {
    const { path } = preview.preview;
    this.previewOwners.delete(path);
    this.previewOwners.set(path, preview.id);
    if (this.previewOwners.size > browserPreviewLimit * 4) this.previewOwners.delete(this.previewOwners.keys().next().value!);
  }
  private shareBrowserPreview(entry: Preload) {
    const preview = this.browserPreview(entry);
    if (preview) {
      this.rememberBrowserPreview(preview);
      this.publish('session-warmed', preview);
    }
  }
  browserPreviews() {
    const result: WarmSessionPreview[] = [];
    let bytes = 0;
    const seen = new Set<string>();
    const current = new Map(this.sessions.cached().map(item => [item.path, item]));
    for (const [path, entry] of [...this.previousPreviews].reverse().concat([...this.preloads])) {
      const item = current.get(path);
      if (!item || !this.samePreload(item, entry.item) || seen.has(path) ||
          this.sessions.metadata.get().archivedSessions?.includes(path)) continue;
      const preview = this.browserPreview(entry);
      if (!preview) continue;
      const size = Buffer.byteLength(JSON.stringify(preview));
      if (bytes + size > browserPreviewCacheBytes) continue;
      bytes += size;
      seen.add(path);
      this.rememberBrowserPreview(preview);
      result.push(preview);
      if (result.length === browserPreviewLimit) break;
    }
    return result.reverse();
  }
  private makePreview(item: SessionItem, transcript: Transcript, revision: string): SessionPreview | undefined {
    const { messages, tools } = historyPage(transcript, revision);
    if (!messages.length) return;
    const preview: SessionPreview = { path: item.path, cwd: item.cwd, transcript: { ...emptyTranscript(), messages, tools }, history: { revision, offset: 0 } };
    if (Buffer.byteLength(JSON.stringify(preview)) > preloadPageBytes) return;
    return preview;
  }

  private queuePreloads() {
    if (this.stopped || this.preloadDisabled || this.preloadTimer || this.changing) return;
    // Yield to discovery and user-initiated opens before warm reads.
    this.preloadTimer = setTimeout(() => {
      this.preloadTimer = undefined;
      this.warmSessions();
    }, 75);
    this.preloadTimer.unref();
  }
  private warmSessions() {
    if (this.stopped || this.preloadDisabled || this.changing) return;
    const metadata = this.sessions.metadata.get();
    const archived = new Set(metadata.archivedSessions);
    const groups = new Map<string, SessionItem[]>();
    for (const item of orderedSessions(this.sessions.cached(), metadata.sessionOrder)) {
      if (archived.has(item.path)) continue;
      const key = metadata.sessionGroups[item.path] ?? UNSORTED;
      const entries = groups.get(key) ?? [];
      if (entries.length < preloadPerFolder) {
        entries.push(item);
        groups.set(key, entries);
      }
    }
    // Round-robin so every folder gets a page warmed early.
    const candidates = Array.from({ length: preloadPerFolder }, (_, index) => [...groups.values()].flatMap(rows => rows[index] ? [rows[index]] : []))
      .flat().slice(0, preloadMaxSessions);
    const wanted = new Map(candidates.map(item => [item.path, item]));
    const browserWanted = new Set(candidates.slice(0, browserPreviewLimit).map(item => item.path));
    for (const [path, entry] of this.preloads) {
      const item = wanted.get(path);
      if (!item || !this.samePreload(item, entry.item)) this.preloads.delete(path);
    }
    for (const item of candidates) {
      if (this.preloadActive >= preloadConcurrency) break;
      if (this.preloads.has(item.path) || this.runs.has(item.id) || (!item.firstMessage && !item.messageCount)) continue;
      const entry: Preload = { item };
      this.preloads.set(item.path, entry);
      this.preloadActive++;
      entry.reading = this.readPreview(item);
      void entry.reading.then(async warm => {
        if (this.preloads.get(item.path) === entry && !this.stopped && !this.runs.has(item.id) &&
            !this.sessions.metadata.get().archivedSessions?.includes(item.path)) {
          entry.preview = warm?.preview;
          entry.page = warm?.page;
          entry.bytes = warm ? Buffer.byteLength(JSON.stringify(warm)) : 0;
          this.trimPreloads();
          if (browserWanted.has(item.path)) this.shareBrowserPreview(entry);
          let cursor = entry.page?.older;
          for (let index = 1; cursor && index < preloadHistoryPages && this.preloads.get(item.path) === entry; index++) {
            const page = await this.cachedOlderPage(entry, cursor);
            cursor = page?.older;
            if (!entry.page) break; // The cache budget was exhausted.
          }
        }
      }).catch(() => {}).finally(() => { entry.reading = undefined; this.preloadActive--; this.queuePreloads(); });
    }
  }
  private trimPreloads() {
    let bytes = [...this.preloads.values(), ...this.previousPreviews.values()].reduce((sum, entry) => sum + (entry.bytes ?? 0), 0);
    // Prefer recent opened previews and early, round-robin warm candidates.
    for (const entry of [...this.preloads.values()].reverse().concat([...this.previousPreviews.values()])) {
      if (bytes <= preloadCacheBytes) break;
      bytes -= entry.bytes ?? 0;
      entry.page = undefined;
      entry.olderPages?.clear();
      entry.preview = undefined;
      entry.bytes = 0;
    }
  }
  private cachedOlderPage(entry: Preload, cursor: string): Promise<NativePage | undefined> {
    const saved = entry.olderPages?.get(cursor);
    if (saved) return Promise.resolve(saved);
    entry.olderReads ??= new Map();
    const pending = entry.olderReads.get(cursor);
    if (pending) return pending;
    const read = this.readNativePage(entry.item.id, cursor).then(page => {
      if (page && this.preloads.get(entry.item.path) === entry && entry.page &&
          (entry.olderPages?.size ?? 0) < preloadHistoryPages - 1) {
        const size = Buffer.byteLength(JSON.stringify(page));
        if (size <= preloadRawBytes) {
          entry.olderPages ??= new Map();
          entry.olderPages.set(cursor, page);
          entry.bytes = (entry.bytes ?? 0) + size;
          this.trimPreloads();
        }
      }
      return page;
    }).finally(() => entry.olderReads?.delete(cursor));
    entry.olderReads.set(cursor, read);
    return read;
  }
  private async compactImageInputs(inputs: unknown[]): Promise<unknown[]> {
    const result: unknown[] = [];
    for (const raw of inputs) {
      const item = record(raw);
      const path = item?.type === 'image' && typeof item.url === 'string'
        ? await importInlineAttachment(this.attachmentsDir, item.url) : undefined;
      result.push(path ? { type: 'localImage', path } : raw);
    }
    return result;
  }
  private async compactHistoryImages(turns: NativeTurn[]): Promise<NativeTurn[]> {
    const result: NativeTurn[] = [];
    for (const turn of turns) {
      const items: unknown[] = [];
      for (const raw of array(turn.items)) {
        const item = nativeItem(raw);
        items.push(item?.type === 'userMessage'
          ? { ...item, content: await this.compactImageInputs(array(item.content)) } : raw);
      }
      result.push({ ...turn, items });
    }
    return result;
  }
  private async readNativePage(threadId: string, cursor?: string): Promise<NativePage | undefined> {
    try {
      const result = await this.codex.request<{ data?: unknown[]; nextCursor?: unknown }>('thread/turns/list', {
        threadId, limit: preloadTurns, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}),
      });
      if (!Array.isArray(result.data) || result.data.length > preloadTurns) throw new Error('Codex returned an invalid history page.');
      const turns = result.data.map(value => nativeTurn(record(value)?.turn ?? value)).filter((value): value is NativeTurn => !!value).reverse();
      const older = text(result.nextCursor) || undefined;
      if (older === cursor && cursor) throw new Error('Codex returned a repeated history cursor.');
      return { turns: await this.compactHistoryImages(turns), older };
    } catch (error) {
      if (error instanceof Error && /method not found|unknown method|does not implement|unsupported method/i.test(error.message)) {
        this.preloadDisabled = true;
        return;
      }
      throw error;
    }
  }
  async *searchMessages(item: SessionItem, signal: AbortSignal): AsyncGenerator<Message[]> {
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      if (signal.aborted) return;
      const page = await this.readNativePage(item.id, cursor);
      if (signal.aborted) return;
      if (!page) {
        // Older servers can read an entire thread but cannot paginate turns.
        const response = await this.codex.request<{ thread?: unknown }>('thread/read', { threadId: item.id, includeTurns: true });
        if (signal.aborted) return;
        const turns = record(response.thread)?.turns;
        if (!Array.isArray(turns)) throw new Error('Conversation search is not available on this Codex server.');
        const history = this.flattenHistory(turns);
        const run = this.runFromThread({ id: item.id, cwd: item.cwd }, item.cwd, '', {}, item.path);
        yield (await this.transcriptFromHistory(run, history.entries, history.turns, true)).messages.reverse();
        return;
      }
      const { entries, turns } = this.flattenHistory(page.turns);
      const run = this.runFromThread({ id: item.id, cwd: item.cwd }, item.cwd, '', {}, item.path);
      yield (await this.transcriptFromHistory(run, entries, turns, true)).messages.reverse();
      cursor = page.older;
      if (cursor && cursors.has(cursor)) throw new Error('Codex returned a repeated history cursor.');
      if (cursor) cursors.add(cursor);
    } while (cursor);
  }
  private async readPreview(item: SessionItem, boundedCache = true): Promise<WarmPage | undefined> {
    const page = await this.readNativePage(item.id);
    if (!page || page.turns.some(turn => isActiveStatus(turn.status))) return;
    if (boundedCache && Buffer.byteLength(JSON.stringify(page)) > preloadRawBytes) return;
    const run = this.runFromThread({ id: item.id, cwd: item.cwd }, item.cwd, '', {}, item.path);
    const { entries, turns } = this.flattenHistory(page.turns);
    const transcript = await this.transcriptFromHistory(run, entries, turns, true);
    return { page, preview: this.makePreview(item, transcript, run.historyRevision) };
  }
  private showOpeningPreview(opening: OpeningNative, preview?: SessionPreview) {
    if (preview && this.openingNative === opening && !opening.previewInvalidated && !this.stopped) {
      this.publish('session-preview', preview);
    }
  }

  private blank(cwd: string): Omit<Snapshot, 'history'> {
    return { cwd, state: null, transcript: emptyTranscript(), runningSessions: [] };
  }
  snapshot(): Snapshot {
    const { messages, tools, ...history } = this.historySlice(this.active);
    return { ...this.view, usage: this.usage.current(), history, transcript: { ...this.view.transcript, messages, tools }, runningSessions: this.runningSessions(), wakePendingSessions: this.wakePendingSessions() };
  }
  activeNativeThreadId(key?: string) { return key && this.active?.key === key ? this.active.thread.id : undefined; }
  private sleepForUpdate(run: Run): UpdateSleep | undefined {
    const goal = run.view.goal, turnId = run.activeTurnId, saved = this.updateSleeps.get(run.thread.id);
    if (!turnId || run.activeTurns.size !== 1 || !run.activeTurns.has(turnId) ||
        !goal || (goal.status !== 'active' && !(goal.status === 'paused' && saved && saved.turnId === turnId && saved.goal.createdAt === goal.createdAt && saved.goal.objective === goal.objective)) ||
        run.nativeDetached || run.terminalErrors.size || run.view.transcript.activity.startsWith('Retrying')) return;
    const deadlines = this.nativeSleeps.get(run);
    const pending = [...run.itemTurns].filter(([id, turn]) => turn === turnId && !run.completedItems.has(id));
    if (!pending.length || pending.some(([id]) => !deadlines?.has(id))) return;
    // A completed command item may still own a live background terminal.
    // Without proof of its exit, it is not safe to interrupt this turn.
    if (Object.entries(run.view.transcript.tools).some(([id, tool]) => run.itemTurns.get(id) === turnId && typeof record(tool.result?.details)?.processId === 'string')) return;
    // Do not race a sleep that is about to wake on its own.
    const deadline = Math.max(...pending.map(([id]) => deadlines!.get(id)!));
    if (pending.some(([id]) => deadlines!.get(id)! <= Date.now() + 5_000)) return;
    const sleep = { threadId: run.thread.id, key: run.key, turnId, itemIds: pending.map(([id]) => id).sort(), goal: { ...goal, threadId: run.thread.id }, deadline };
    if (goal.status === 'paused' && (!saved || !sameUpdateSleep(sleep, saved))) return;
    return sleep;
  }
  private baseIdleForUpdate(run: Run) {
    return !run.hydrating && !this.submitting.has(run) && !run.queued.length &&
      !run.awaitingQueuedTurn && !run.restoring.size && !run.view.goalUnavailable;
  }
  idleForUpdate(allowSleep = false) {
    if (this.changing || this.textWorker.isBusy() || this.recoveringSleep) return false;
    if ([...this.runs.values()].some(run => this.exitNotifications.has(run.thread.id) || this.exitChecks.has(run))) return false;
    return [...this.runs.values()].every(run => this.baseIdleForUpdate(run) &&
      ((!run.view.transcript.busy && !run.activeTurnId && !run.activeTurns.size && run.view.goal?.status !== 'active') ||
        (allowSleep && !!this.sleepForUpdate(run))));
  }
  // The browser run map is not a complete inventory of native Codex work.
  // A native queue, goal, or subagent can begin work after its UI run was
  // retired. An automatic update must never shut down on that stale view.
  async nativeIdleForUpdate(allowSleep = false): Promise<number | undefined> {
    if (!this.idleForUpdate(allowSleep)) return;
    const revision = this.nativeActivityRevision;
    const signal = AbortSignal.timeout(2_500);
    try {
      const ids = new Set<string>();
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        const page = await boundedCodexRequest<{ data?: unknown[]; nextCursor?: unknown }>(this.codex, 'thread/loaded/list',
          { limit: 100, ...(cursor ? { cursor } : {}) }, 2_500, signal);
        if (!Array.isArray(page.data) || page.data.some(id => typeof id !== 'string' || !id)) return;
        for (const id of page.data as string[]) ids.add(id);
        cursor = text(page.nextCursor) || undefined;
        if (cursor && cursors.has(cursor)) return;
        if (cursor) cursors.add(cursor);
      } while (cursor);
      if (allowSleep && [...this.runs.values()].some(run => this.sleepForUpdate(run) && !ids.has(run.thread.id))) return;
      const list = [...ids];
      for (let offset = 0; offset < list.length; offset += 12) {
        const idle = await Promise.all(list.slice(offset, offset + 12).map(async threadId => {
          if (this.textWorker.owns(threadId)) return false;
          const run = this.runs.get(threadId);
          let thread: Native | undefined;
          try {
            const response = await boundedCodexRequest<{ thread?: unknown }>(this.codex, 'thread/read',
              { threadId, includeTurns: false }, 2_500, signal);
            thread = record(response.thread);
          } catch (error) {
            // Some older builds cannot read a brand-new, never-submitted
            // thread before its rollout exists. Only allow a locally known
            // empty thread with no admitted work; unknown threads fail closed.
            return !!run && !run.hasStarted && !this.submitting.has(run) && !run.view.transcript.busy &&
              error instanceof Error && /no rollout found/i.test(error.message);
          }
          if (thread?.id !== threadId) return false;
          const sleep = allowSleep && run && this.sleepForUpdate(run);
          if (!isInactiveThreadStatus(record(thread.status)?.type)) {
            if (!sleep || record(thread.status)?.type !== 'active') return false;
            const [queue, goal, turns] = await Promise.all([
              boundedCodexRequest<{ data?: unknown[] }>(this.codex, 'thread/queue/list', { threadId, cursor: null }, 2_500, signal),
              boundedCodexRequest<{ goal?: ThreadGoal | null }>(this.codex, 'thread/goal/get', { threadId }, 2_500, signal),
              boundedCodexRequest<{ data?: unknown[] }>(this.codex, 'thread/turns/list',
                { threadId, limit: 1, sortDirection: 'desc', itemsView: 'full' }, 2_500, signal),
            ]);
            const turn = nativeTurn(record(turns.data?.[0])?.turn ?? turns.data?.[0]);
            const items = Array.isArray(turn?.items) ? turn.items : undefined;
            return Array.isArray(queue.data) && !queue.data.length && goal.goal?.threadId === threadId &&
              goal.goal.status === sleep.goal.status && goal.goal.createdAt === sleep.goal.createdAt &&
              goal.goal.objective === sleep.goal.objective && turn?.id === sleep.turnId && isActiveStatus(turn.status) &&
              !!items && sleep.itemIds.every(id => items.some(raw => {
                const item = nativeItem(raw);
                return item?.id === id && item.type === 'sleep' && number(item.completedAtMs) === undefined;
              })) && items.every(raw => {
                const item = nativeItem(raw);
                return !!item && run!.itemTurns.get(item.id) === sleep.turnId &&
                  (run!.completedItems.has(item.id) || item.type === 'sleep' && this.nativeSleeps.get(run!)?.has(item.id) && number(item.completedAtMs) === undefined);
              });
          }
          if (sleep) return false; // A local sleeping turn must also be natively active.
          // A direct-input thread can have a queued turn or an active goal
          // during an idle handoff, even if Canvas missed its update.
          if ((!run || run.hasStarted) && thread.canAcceptDirectInput !== false && record(thread.status)?.type === 'idle') {
            const [queue, goal] = await Promise.all([
              boundedCodexRequest<{ data?: unknown[] }>(this.codex, 'thread/queue/list', { threadId, cursor: null }, 2_500, signal),
              boundedCodexRequest<{ goal?: ThreadGoal | null }>(this.codex, 'thread/goal/get', { threadId }, 2_500, signal)
                .catch(error => { if (unavailableGoalApi(error)) return { goal: null }; throw error; }),
            ]);
            if (!Array.isArray(queue.data) || queue.data.length || goal.goal?.status === 'active') return false;
          }
          return true;
        }));
        if (idle.some(value => !value) || signal.aborted || !this.nativeUpdateLeaseValid(revision, allowSleep)) return;
      }
      return this.nativeUpdateLeaseValid(revision, allowSleep) ? revision : undefined;
    } catch {
      return; // A failed native status lookup must never authorize shutdown.
    }
  }

  nativeUpdateLeaseValid(revision: number, allowSleep = false) {
    return this.nativeActivityRevision === revision && this.idleForUpdate(allowSleep);
  }

  setUpdateDrain(locked: boolean) { this.updateDrain = locked; }

  private async saveUpdateSleep(sleep: UpdateSleep) {
    await mkdir(this.sleepJournal, { recursive: true, mode: 0o700 });
    const path = this.sleepFile(sleep.threadId), temp = path + '.tmp';
    await writeFile(temp, JSON.stringify(sleep), { mode: 0o600 });
    await rename(temp, path);
    this.updateSleeps.set(sleep.threadId, sleep);
  }

  private async forgetUpdateSleep(threadId: string) {
    await rm(this.sleepFile(threadId), { force: true });
    this.updateSleeps.delete(threadId);
  }

  // Called only under the authenticated admission lock. Pause goal continuation
  // before interrupting its exact native sleeping turn, and journal the original
  // wake deadline before changing any native state. Never replay a prompt.
  async prepareSleepUpdate() {
    if (this.idleForUpdate()) return true;
    if (!this.updateDrain || !this.idleForUpdate(true)) return false;
    const candidates = [...this.runs.values()].flatMap(run => {
      const sleep = this.sleepForUpdate(run);
      return sleep ? [{ run, sleep }] : [];
    });
    try {
      for (const { run, sleep } of candidates) {
        const lease = await this.nativeIdleForUpdate(true);
        if (!this.updateDrain || lease === undefined || !this.nativeUpdateLeaseValid(lease, true)) return false;
        if (sleep.goal.status === 'paused') continue; // Previously journaled during a cancelled update.
        await this.saveUpdateSleep(sleep);
        if (!this.updateDrain || !this.nativeUpdateLeaseValid(lease, true) || !sameUpdateSleep(this.sleepForUpdate(run), sleep)) {
          await this.forgetUpdateSleep(sleep.threadId);
          return false;
        }
        const version = run.goalVersion;
        const result = await boundedCodexRequest<{ goal: ThreadGoal }>(this.codex, 'thread/goal/set',
          { threadId: sleep.threadId, origin: 'user', status: 'paused' }, 2_500);
        if (result.goal?.status !== 'paused' || result.goal.threadId !== sleep.threadId ||
            result.goal.createdAt !== sleep.goal.createdAt || result.goal.objective !== sleep.goal.objective) return false;
        if (run.goalVersion === version) this.applyGoal(run, result.goal);
      }
      // Pausing can race the natural wake or a different native turn. Verify
      // all loaded work again before issuing any interrupt; do not interrupt
      // a turn which has advanced beyond the observed sleep.
      const lease = await this.nativeIdleForUpdate(true);
      if (!this.updateDrain || lease === undefined || !this.nativeUpdateLeaseValid(lease, true)) return false;
      const sleeping = candidates.filter(({ run, sleep }) =>
        sameUpdateSleep(this.sleepForUpdate(run), sleep) && run.view.goal?.status === 'paused');
      if ([...this.runs.values()].some(run => run.activeTurns.size && !sleeping.some(candidate => candidate.run === run))) return false;
      if (sleeping.length !== candidates.filter(({ run }) => run.activeTurns.size).length) return false;
      await Promise.all(sleeping.map(({ run, sleep }) => this.interruptTurn(run, sleep.turnId, 2_500)));
      const until = Date.now() + 1_500;
      while (!this.idleForUpdate() && Date.now() < until) await delay(20);
      return this.idleForUpdate();
    } catch (error) { this.error(error); return false; }
  }

  async loadUpdateSleeps() {
    try {
      for (const name of await readdir(this.sleepJournal)) {
        if (!name.endsWith('.json')) continue;
        const value = JSON.parse(await readFile(resolve(this.sleepJournal, name), 'utf8')) as UpdateSleep;
        if (typeof value.threadId !== 'string' || typeof value.key !== 'string' ||
            typeof value.turnId !== 'string' || !Array.isArray(value.itemIds) || !value.itemIds.length ||
            !value.itemIds.every(id => typeof id === 'string') || !Number.isSafeInteger(value.deadline) ||
            value.goal?.threadId !== value.threadId || value.goal.status !== 'active' ||
            this.sleepFile(value.threadId) !== resolve(this.sleepJournal, name)) continue;
        this.updateSleeps.set(value.threadId, value);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.error(error);
    }
    this.sleepRecoveryTimer = setInterval(() => { void this.recoverUpdateSleeps(); }, 1_000);
    this.sleepRecoveryTimer.unref();
  }

  private async recoverUpdateSleeps() {
    if (this.stopped || this.updateDrain || this.changing || this.recoveringSleep) return;
    const sleep = [...this.updateSleeps.values()].find(value => value.deadline <= Date.now() && !this.runs.get(value.threadId)?.view.transcript.busy);
    if (!sleep) return;
    this.recoveringSleep = this.changing = true;
    try {
      if (this.sessions.metadata.get().archivedSessions?.includes(sleep.key)) { await this.forgetUpdateSleep(sleep.threadId); return; }
      let run = this.runs.get(sleep.threadId);
      if (run && (run.view.transcript.busy || this.submitting.has(run))) return;
      if (!run) {
        const target = await this.sessions.requireKnown(sleep.key);
        if (target.id !== sleep.threadId) { await this.forgetUpdateSleep(sleep.threadId); return; }
        const developerInstructions = await this.sessionInstructions(target);
        this.openingNative = { id: target.id, notifications: [] };
        const response = await this.codex.request<{ thread?: unknown }>('thread/resume',
          { threadId: target.id, developerInstructions, config: progressToolConfig });
        const thread = nativeThread(response.thread);
        if (thread.id !== target.id) throw new Error('Codex returned the wrong conversation.');
        run = await this.makeRun(thread, await workingDirectory(thread.cwd), developerInstructions, record(response) ?? {}, target.path, true);
        this.background.set(thread.id, run);
      }
      const result = await this.codex.request<{ goal: ThreadGoal | null }>('thread/goal/get', { threadId: sleep.threadId });
      const goal = result.goal;
      if (!goal || goal.status !== 'paused' || goal.threadId !== sleep.threadId ||
          goal.createdAt !== sleep.goal.createdAt || goal.objective !== sleep.goal.objective) {
        await this.forgetUpdateSleep(sleep.threadId);
        return;
      }
      if (run.view.transcript.busy || run.activeTurns.size || run.queued.length || run.nativeDetached || run.view.goalUnavailable) return;
      const version = run.goalVersion;
      const [native, queue] = await Promise.all([
        this.codex.request<{ thread?: unknown }>('thread/read', { threadId: sleep.threadId, includeTurns: false }),
        this.loadQueue(sleep.threadId),
      ]);
      const thread = record(native.thread);
      if (thread?.id !== sleep.threadId || record(thread.status)?.type !== 'idle' || queue.length) return;
      if (this.stopped || run.disposed || run.goalVersion !== version || run.view.transcript.busy || run.activeTurns.size || run.view.goal?.status !== 'paused' ||
          run.view.goal.createdAt !== goal.createdAt || run.view.goal.objective !== goal.objective) return;
      const resumed = await this.codex.request<{ goal: ThreadGoal }>('thread/goal/set',
        { threadId: sleep.threadId, origin: 'user', status: 'active' });
      if (resumed.goal?.status !== 'active' || resumed.goal.threadId !== sleep.threadId) throw new Error('Could not resume the update-paused goal.');
      if (run.goalVersion === version) this.applyGoal(run, resumed.goal);
      await this.forgetUpdateSleep(sleep.threadId);
    } catch (error) { this.error(error); }
    finally {
      this.openingNative = undefined;
      this.recoveringSleep = false;
      this.finishChange();
    }
  }

  private runningSessions() {
    const active = this.active?.view.transcript.busy ? [this.active.key] : [];
    return [...new Set([...active, ...[...this.background.values()].filter(run => run.view.transcript.busy).map(run => run.key)])];
  }
  private wakePendingSessions(): PendingCommandWake[] {
    return [...this.runs.values()].flatMap(run => {
      if (run.disposed || run.preventQueueStart) return [];
      const pending = this.exitNotifications.pending(run.thread.id);
      const commands = pending.map(({ itemId, exited, cancelling }) => {
        const tool = run.toolsByItem.get(itemId);
        const command = tool?.name === 'bash' ? text(record(tool.args)?.command) : undefined;
        const preview = command && command.length > 2000 ? command.slice(0, 1999) + '…' : command;
        return { itemId, command: preview, exited, ...(cancelling ? { cancelling: true } : {}) };
      });
      if (!commands.length && !this.exitChecks.has(run) &&
          !run.queued.some(item => isExitCallback(item.clientUserMessageId, item.input))) return [];
      return [{ sessionId: run.key, commands }];
    });
  }
  private lastPublishedWakes = '';
  private publishWakes() {
    const pending = this.wakePendingSessions();
    const key = JSON.stringify(pending);
    if (key === this.lastPublishedWakes) return;
    this.lastPublishedWakes = key;
    this.publish('wake-pending', pending);
  }
  private publishRuns() { this.publish('runs', this.runningSessions()); this.publishWakes(); }
  private historySlice(run?: Run, before?: number): HistoryPage {
    const origin = run?.historyOrigin ?? 0;
    const page = historyPage(run?.view.transcript ?? this.view.transcript, this.historyRevision, before === undefined ? undefined : before - origin);
    const offset = page.offset + origin;
    return { ...page, offset, before: page.offset > 0 || run?.olderCursor ? `${page.revision}:${offset}` : undefined };
  }
  async history(sessionId: string, cursor: string): Promise<HistoryPage> {
    const run = this.active, revision = this.historyRevision;
    const current = () => !this.changing && this.active === run && this.historyRevision === revision;
    if (!run || run.key !== sessionId || !current() || !cursor.startsWith(`${revision}:`)) {
      throw new Conflict('The conversation changed. Reload it before loading earlier messages.');
    }
    const value = cursor.slice(revision.length + 1), offset = Number(value);
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(offset) || offset < run.historyOrigin) throw new Error('Invalid history cursor.');
    while (offset === run.historyOrigin && run.olderCursor) {
      // Multi-tab scrolls can share the same request; neither prepends twice.
      run.paging ??= this.prependHistory(run, run.olderCursor).finally(() => { run.paging = undefined; });
      await run.paging;
      if (!current()) throw new Conflict('The conversation changed. Reopen it to load earlier messages.');
    }
    return this.historySlice(run, offset);
  }
  private async prependHistory(run: Run, cursor: string) {
    const entry = this.preloads.get(run.key);
    const page = entry?.page && entry.item.id === run.thread.id
      ? await this.cachedOlderPage(entry, cursor) : await this.readNativePage(run.thread.id, cursor);
    if (!page) throw new Error('This Codex version cannot load earlier turns.');
    const older = this.runFromThread(run.thread, run.cwd, run.developerInstructions, {}, run.key);
    const { turns, entries } = this.flattenHistory(page.turns);
    const transcript = await this.transcriptFromHistory(older, entries, turns);
    if (run.disposed) return;
    for (const [id, turn] of older.itemTurns) run.itemTurns.set(id, turn);
    // The offset of already displayed rows does not change when we prepend.
    run.historyOrigin -= visibleMessages(transcript.messages).length;
    run.olderCursor = page.older;
    const live = run.view.transcript;
    run.view.transcript = { ...live, messages: [...transcript.messages, ...live.messages], tools: { ...transcript.tools, ...live.tools } };
  }
  private error(error: unknown) { this.publish('notice', error instanceof Error ? error.message : String(error)); }
  private disconnected(error: Error) {
    this.nativeActivityRevision++;
    this.transportEpoch++;
    this.models = undefined;
    this.modelNative.clear();
    this.exitNotifications.clear();
    for (const run of this.runs.values()) {
      run.nativeDetached = true;
      run.disconnectedTurnId = run.activeTurnId ?? run.disconnectedTurnId;
      run.lifecycleRevision++;
      run.exitEpoch = (run.exitEpoch ?? 0) + 1;
      run.queued = run.queued.filter(item => !isExitCallback(item.clientUserMessageId, item.input));
    }
    this.publishWakes();
    this.preloads.clear();
    this.previousPreviews.clear();
    if (this.previewOwners.size) this.publish('session-previews-invalidated', [...this.previewOwners.keys()]);
    this.previewOwners.clear();
    this.preloadDisabled = false;
    this.error(error);
    for (const run of this.runs.values()) {
      if (run.disposed || !run.view.transcript.busy) continue;
      let endedAssistant = false;
      for (const assistant of [...run.assistants.values()].flat()) {
        if (assistant.message.stopReason !== 'pending') continue;
        assistant.message.stopReason = 'error';
        assistant.message.errorMessage = error.message;
        this.dispatch(run, { type: 'message_end', message: assistant.message });
        endedAssistant = true;
      }
      // A transport can disappear after turn/start but before Codex emits its
      // first item. Leave a visible terminal response rather than an endlessly
      // blank "Working" state.
      if (!endedAssistant && run.activeTurnId) {
        const assistant = this.assistant(run, run.activeTurnId);
        assistant.message.stopReason = 'error';
        assistant.message.errorMessage = error.message;
        this.dispatch(run, { type: 'message_end', message: assistant.message });
      }
      run.activeTurns.clear();
      run.activeTurnId = undefined;
      run.progressTurn = undefined;
      run.awaitingQueuedTurn = false;
      this.clearQueuedTurnWait(run);
      this.settle(run);
    }
  }

  private async modelSnapshot(): Promise<Model[]> {
    if (this.models) return this.models;
    if (this.modelsLoading) return this.modelsLoading;
    this.modelsLoading = this.codex.request<{ data?: unknown[]; models?: unknown[] }>('model/list', { limit: 100, includeHidden: false }).then(response => {
      const models: Model[] = [];
      this.modelNative.clear();
      for (const raw of response.data ?? response.models ?? []) {
        const model = record(raw), id = model && text(model.id);
        if (!model || !id) continue;
        const inputs = array(model.inputModalities).filter((value): value is string => typeof value === 'string');
        const provider = text(model.modelProvider) ?? 'openai';
        const browser: Model = { id, provider, name: text(model.displayName) ?? text(model.model) ?? id, ...(inputs.length ? { input: inputs } : {}) };
        models.push(browser);
        this.modelNative.set(`${provider}:${id}`, model as NativeModel);
      }
      this.models = models;
      return models;
    }).finally(() => { this.modelsLoading = undefined; });
    return this.modelsLoading;
  }
  private modelFor(run: Run): Model | undefined {
    if (!run.modelId) return;
    const exact = this.models?.find(model => model.id === run.modelId && model.provider === run.provider);
    return exact ?? this.models?.find(model => model.id === run.modelId);
  }
  private nativeModel(model: Pick<Model, 'id' | 'provider'>) {
    return this.modelNative.get(`${model.provider}:${model.id}`) ?? [...this.modelNative.values()].find(item => item.id === model.id);
  }
  private availableLevels(native: NativeModel | undefined, effort: ThinkingLevel): ThinkingLevel[] {
    const levels = array(native?.supportedReasoningEfforts).map(option => {
      if (typeof option === 'string') return option;
      return text(record(option)?.reasoningEffort);
    }).filter((value): value is string => !!value).map(value => asThinking(value));
    return [...new Set([...levels, effort])];
  }
  private levelsFor(run: Run): ThinkingLevel[] {
    const next = this.nextTurnSettings.get(run.key);
    const model = next?.model ?? (run.modelId ? { id: run.modelId, provider: run.provider } : undefined);
    return this.availableLevels(model ? this.nativeModel(model) : undefined, next?.effort ?? run.effort);
  }
  private reviewLevelsFor(model: Pick<Model, 'id' | 'provider'>, fallback: ThinkingLevel) {
    const native = this.nativeModel(model);
    return this.availableLevels(native, asThinking(native?.defaultReasoningEffort, fallback));
  }
  private nextReviewLevels(run: Run) {
    const next = this.nextTurnSettings.get(run.key);
    const model = next?.model ?? (run.modelId ? { id: run.modelId, provider: run.provider } : undefined);
    return model ? this.reviewLevelsFor(model, next?.effort ?? run.effort) : [];
  }
  private shouldStageSettings(run: Run) {
    return run.view.transcript.busy || run.activeTurns.size > 0 || run.awaitingQueuedTurn || run.queued.length > 0 ||
      this.submitting.has(run) || this.nextTurnSettings.has(run.key);
  }
  private stageSettings(run: Run, changes: NextTurnSettings) {
    this.nextTurnSettings.set(run.key, { ...this.nextTurnSettings.get(run.key), ...changes });
    this.refreshState(run);
  }
  async newChatOptions(cwd = this.sessions.homeDirectory): Promise<NewChatOptions> {
    const [catalog, response] = await Promise.all([
      this.modelSnapshot().catch(() => []),
      this.codex.request<{ config?: unknown }>('config/read', { cwd, includeLayers: false }).catch(() => undefined),
    ]);
    const config = record(response?.config);
    const configuredId = text(config?.model), configuredProvider = text(config?.model_provider);
    const models: NewChatModel[] = catalog.map(model => {
      const native = this.nativeModel(model);
      const defaultThinkingLevel = asThinking(native?.defaultReasoningEffort);
      return { ...model, defaultThinkingLevel, levels: this.availableLevels(native, defaultThinkingLevel) };
    });
    let model = configuredId
      ? models.find(item => item.id === configuredId && (!configuredProvider || item.provider === configuredProvider))
      : models.find(item => (!configuredProvider || item.provider === configuredProvider) && this.nativeModel(item)?.isDefault === true)
        ?? models.find(item => !configuredProvider || item.provider === configuredProvider);
    if (!model && configuredId) {
      const defaultThinkingLevel = asThinking(config?.model_reasoning_effort);
      model = { id: configuredId, provider: configuredProvider ?? 'openai', name: configuredId, defaultThinkingLevel, levels: [defaultThinkingLevel] };
      models.unshift(model);
    }
    const thinkingLevel = asThinking(config?.model_reasoning_effort, model?.defaultThinkingLevel);
    return { models, model, thinkingLevel };
  }
  private stateForBrowser(run: Run): SessionState {
    const next = this.nextTurnSettings.get(run.key), nativeModel = this.modelFor(run);
    const model = next?.model ?? nativeModel;
    return {
      ...(model ? { model } : {}),
      ...(next?.model ? { activeModel: nativeModel, nextModelSelected: true } : {}),
      thinkingLevel: next?.effort ?? run.effort,
      isStreaming: run.view.transcript.busy,
      isCompacting: run.view.transcript.activity === 'Compacting context',
      steeringMode: 'one-at-a-time', followUpMode: 'one-at-a-time',
      sessionFile: run.key, sessionId: run.key, ...(run.name ? { sessionName: run.name } : {}),
      autoCompactionEnabled: true, messageCount: run.view.transcript.messages.length,
      pendingMessageCount: run.queued.filter(submission => !isExitCallback(submission.clientUserMessageId, submission.input)).length,
    };
  }
  private refreshState(run: Run, shouldPublish = run === this.active) {
    run.view.state = this.stateForBrowser(run);
    if (shouldPublish && !this.changing) this.publish('state', run.view.state);
  }
  private applyEventState(run: Run, event: CanvasAgentEvent) {
    const state = run.view.state;
    if (!state) return;
    if (event.type === 'session_info_changed') state.sessionName = event.name;
    if (event.type === 'thinking_level_changed') state.thinkingLevel = event.level;
    if (event.type === 'queue_update') state.pendingMessageCount = event.steering.length + event.followUp.length;
    if (event.type === 'compaction_start') state.isCompacting = true;
    if (event.type === 'compaction_end' || event.type === 'agent_settled') state.isCompacting = false;
    state.isStreaming = run.view.transcript.busy;
    state.messageCount = run.view.transcript.messages.length;
  }
  private dispatch(run: Run, event: CanvasAgentEvent) {
    if (run.disposed) return;
    if (event.type === 'agent_start' || event.type === 'message_start' && event.message.role === 'user') this.reviewInputChanged(run);
    // A run can serve many turns. Settlement only guards duplicate completion
    // for one turn boundary, so a new turn must make it eligible again.
    if (event.type === 'agent_start' || event.type === 'compaction_start' && !run.view.transcript.busy) {
      run.settling = false;
      run.settledReplyPreview = undefined;
    }
    run.view.transcript = reduceTranscript(run.view.transcript, event);
    this.applyEventState(run, event);
    const active = run === this.active;
    if (active && !this.holdingTranscript) this.publish('agent', event);
    if (event.type === 'agent_start' || event.type === 'agent_settled' || event.type === 'compaction_start') this.publishRuns();
    if (event.type === 'agent_settled') {
      this.startReview(run);
      if (active || this.background.has(run.thread.id)) void this.complete(run.key, this.updateSleeps.has(run.thread.id) || suppressGoalNotification(run.view.goal?.status), event.aborted ? undefined : run.settledReplyPreview).catch(error => this.error(error));
      this.refreshState(run, active);
      if (active) {
        void this.usage.refresh();
        this.publish('sessions-changed', null);
      } else if (this.background.get(run.thread.id) === run) {
        if (!run.view.goalUnavailable && run.view.goal?.status !== 'active' && !this.exitNotifications.has(run.thread.id)) void this.disposeRun(run);
        this.publishRuns();
        this.publish('sessions-changed', null);
      }
      this.exitNotifications.end(run.thread.id);
      this.checkExit(run);
    }
    if (event.type === 'session_info_changed' || (event.type === 'message_end' && event.message.role === 'user')) this.publish('sessions-changed', null);
  }
  private async complete(path: string, notificationSuppressed: boolean, preview?: string) {
    const next = await this.sessions.metadata.update(metadata => {
      const old = metadata.sessionActivity?.[path];
      return { ...metadata, sessionActivity: { ...metadata.sessionActivity, [path]: { completed: Math.max(Date.now(), (old?.completed ?? 0) + 1), read: old?.read ?? 0, ...(notificationSuppressed ? { notificationSuppressed: true } : {}) } } };
    });
    // Keep reply excerpts out of persisted metadata and out of broadcasts.
    // Only a tab preparing the exact unread notification requests its preview.
    this.notificationPreviews.delete(path);
    const receipt = next.sessionActivity?.[path];
    if (preview && receipt) {
      this.notificationPreviews.set(path, { completed: receipt.completed, text: preview });
      while (this.notificationPreviews.size > 128) this.notificationPreviews.delete(this.notificationPreviews.keys().next().value!);
    }
    this.publish('metadata', next);
  }
  unreadNotificationPreview(path: string, completed: number) {
    const metadata = this.sessions.metadata.get();
    const receipt = metadata.sessionActivity?.[path];
    const preview = this.notificationPreviews.get(path);
    if (receipt?.completed !== completed || receipt.read >= completed || receipt.notificationSuppressed ||
        metadata.archivedSessions?.includes(path) || preview?.completed !== completed) return undefined;
    return preview.text;
  }
  async markRead(path: string, completed: number) {
    if (!Number.isSafeInteger(completed) || completed < 1) throw new Error('Invalid completion receipt.');
    const next = await this.sessions.metadata.update(metadata => {
      const old = metadata.sessionActivity?.[path];
      if (!old || old.completed !== completed || old.read >= completed) return metadata;
      return { ...metadata, sessionActivity: { ...metadata.sessionActivity, [path]: { ...old, read: completed } } };
    });
    this.publish('metadata', next);
    return next;
  }

  private runFromThread(thread: NativeThread, cwd: string, developerInstructions: string, details: Native = {}, key = thread.id): Run {
    const model = text(details.model) ?? text(thread.model);
    const provider = text(details.modelProvider) ?? text(thread.modelProvider) ?? 'openai';
    const effort = asThinking(details.reasoningEffort ?? thread.reasoningEffort);
    const name = text(thread.name);
    return {
      key, thread, cwd, developerInstructions, view: this.blank(cwd), historyRevision: randomUUID(), historyOrigin: 0, disposed: false, hydrating: true, deferred: [],
      modelId: model, provider, effort, ...(name ? { name } : {}), activeTurns: new Set(), lifecycleRevision: 0, terminalErrors: new Map(), completedItems: new Set(), finishedTurns: new Set(), assistants: new Map(), assistantItems: new Map(), itemTurns: new Map(),
      itemTimes: new Map(), seenItems: new Set(), toolsByItem: new Map(), localUsers: new Map(), queued: [], restoring: new Set(), queueVersion: 0, goalVersion: 0,
      awaitingQueuedTurn: false, preventQueueStart: false, settling: false, hasStarted: false,
    };
  }
  private async makeRun(thread: NativeThread, cwd: string, developerInstructions: string, details: Native = {}, key = thread.id, historyLoaded = false, page?: NativePage): Promise<Run> {
    if (!developerInstructions.trim()) throw new Conflict('Could not load session instructions.');
    const run = this.runFromThread(thread, cwd, developerInstructions, details, key);
    if (this.openingNative?.id === thread.id) run.deferred.push(...this.openingNative.notifications);
    this.runs.set(thread.id, run);
    try {
      // Existing opens use their resume response immediately. A cold model
      // catalog loads through the browser's independent model controls.
      if (!historyLoaded) await this.modelSnapshot().catch(() => []);
      await this.hydrate(run, historyLoaded, page);
      return run;
    } catch (error) {
      this.runs.delete(thread.id);
      throw error;
    }
  }
  private async hydrate(run: Run, historyLoaded = false, page?: NativePage) {
    const { entries, turns } = historyLoaded
      ? this.flattenHistory(page?.turns ?? array(run.thread.turns))
      : await this.loadHistory(run.thread.id, run.developerInstructions);
    const loadGoal = () => this.refreshGoal(run);
    const queueVersion = historyLoaded ? ++run.queueVersion : undefined;
    const queue = historyLoaded ? this.loadQueue(run.thread.id).catch(() => undefined) : undefined;
    const goal = historyLoaded ? loadGoal() : undefined;
    run.view.transcript = await this.transcriptFromHistory(run, entries, turns);
    run.olderCursor = page?.older;
    run.hasStarted = !!(turns.length || run.olderCursor || isActiveStatus(record(run.thread.status)?.type));
    const status = record(run.thread.status)?.type;
    const latestTurn = turns.at(-1);
    const active = latestTurn && !isInactiveThreadStatus(status) && isActiveStatus(latestTurn.status) ? latestTurn : undefined;
    if (active) { run.activeTurnId = active.id; run.activeTurns.add(active.id); this.trackProgressTurn(run, active); }
    // A thread-level active flag can outlive the actual turn. A hydrated
    // conversation is Working only if its latest native turn is active.
    if (active) run.view.transcript = { ...run.view.transcript, busy: true, activity: 'Working', runStartedAt: turnTime(active.startedAt) };
    await Promise.all([
      queue ? queue.then(submissions => {
        if (submissions && !run.disposed && queueVersion === run.queueVersion) this.publishQueue(run, submissions);
      }) : this.refreshQueue(run).catch(() => {}),
      goal ?? loadGoal(),
    ]);
    run.view.state = this.stateForBrowser(run);
    run.hydrating = false;
    const deferred = run.deferred.splice(0);
    for (const notification of deferred) this.handleNotification(run, notification);
  }
  private async loadHistory(threadId: string, developerInstructions: string): Promise<{ entries: NativeEntry[]; turns: NativeTurn[] }> {
    // Legacy hydration for new and rewritten sessions.
    let response: { thread?: unknown };
    try { response = await this.codex.request<{ thread?: unknown }>('thread/resume', { threadId, developerInstructions, config: progressToolConfig }); }
    catch (error) {
      // A newly-created Codex thread has no rollout until its first turn.
      if (error instanceof Error && /no rollout found/i.test(error.message)) return { entries: [], turns: [] };
      throw error;
    }
    return this.flattenHistory(array(nativeThread(response.thread).turns));
  }
  private flattenHistory(rawTurns: unknown[]): { entries: NativeEntry[]; turns: NativeTurn[] } {
    const turns: NativeTurn[] = [];
    const entries: NativeEntry[] = [];
    for (const rawTurn of rawTurns) {
      const turn = nativeTurn(rawTurn);
      if (!turn) continue;
      turns.push(turn);
      for (const rawItem of array(turn.items)) {
        const item = nativeItem(rawItem);
        if (!item) continue;
        entries.push({ turnId: turn.id, item, startedAtMs: number(item.startedAtMs), completedAtMs: number(item.completedAtMs) });
      }
    }
    return { entries, turns };
  }

  private async transcriptFromHistory(run: Run, entries: NativeEntry[], turns: NativeTurn[], preview = false): Promise<Transcript> {
    const messages: Message[] = [];
    const tools: Record<string, ToolExecution> = {};
    let index = 0;
    for (const turn of turns) {
      let hasUser = false;
      while (entries[index]?.turnId === turn.id) {
        const { item, turnId, startedAtMs: start, completedAtMs: end } = entries[index++];
        const timestamp = start ?? itemTime(item);
        run.itemTurns.set(item.id, turnId); run.itemTimes.set(item.id, timestamp); run.seenItems.add(item.id);
        if (!isActiveStatus(turn.status) || end !== undefined) run.completedItems.add(item.id);
        if (item.type === 'userMessage') {
          this.sealAssistant(run, turnId);
          const inputs = array(item.content);
          if (isExitCallback(item.clientId, inputs)) continue;
          const displayInputs = await this.compactImageInputs(inputs);
          const user = preview ? this.projectUser(this.displayInputs(displayInputs), timestamp, item.id, inputs)
            : this.userFromItem(run, { ...item, content: displayInputs }, timestamp);
          user.workStartedAtMs ??= hasUser ? start ?? end ?? undefined : turnTime(turn.startedAt) ?? start ?? end ?? undefined;
          user.workSteered ??= hasUser;
          hasUser = true;
          messages.push(user);
          continue;
        }
        if (item.type === 'contextCompaction') {
          messages.push({ role: 'compactionSummary', summary: 'Context compacted by Codex.', timestamp, entryId: item.id });
          continue;
        }
        if (item.type === 'reasoning' || item.type === 'plan' || item.type === 'hookPrompt') {
          const assistant = this.assistant(run, turnId, timestamp, item.id, messages);
          const thinking = thinkingText(item);
          assistant.thinkingBlocks.set(item.id, assistant.message.content.length);
          if (item.type === 'reasoning' && !end) assistant.reasoning.set(item.id, reasoningStream(item));
          assistant.message.content.push({ type: 'thinking', thinking, source: item.type, ...(item.type === 'reasoning' ? { summaryParts: orderedSummaries(reasoningStream(item)) } : {}), startedAtMs: start ?? undefined, completedAtMs: end ?? undefined });
          continue;
        }
        if (item.type === 'agentMessage') {
          const assistant = this.assistant(run, turnId, timestamp, item.id, messages);
          assistant.textBlocks.set(item.id, assistant.message.content.length);
          assistant.message.content.push({ type: 'text', text: text(item.text) ?? '', itemId: item.id, startedAtMs: start ?? end ?? undefined, ...(text(item.phase) ? { phase: text(item.phase) } : {}) });
          continue;
        }
        const tool = this.toolShape(item);
        if (tool) {
          const assistant = this.assistant(run, turnId, timestamp, item.id, messages);
          const index = assistant.message.content.length;
          assistant.blocks.set(item.id, index);
          assistant.message.content.push({ type: 'toolCall', id: item.id, name: tool.name, arguments: tool.args });
          run.toolsByItem.set(item.id, { name: tool.name, args: tool.args, turnId });
          const startedAtMs = start ?? number(item.startedAtMs);
          const completedAtMs = end ?? number(item.completedAtMs);
          tools[item.id] = {
            toolName: tool.name, args: tool.args, running: false, ...(tool.group ? { group: tool.group } : {}), result: { content: [{ type: 'text', text: tool.output }], details: tool.details }, isError: tool.isError, durationMs: tool.durationMs,
            ...(startedAtMs !== undefined ? { startedAtMs } : {}), ...(completedAtMs !== undefined ? { completedAtMs } : {}),
          };
          continue;
        }
      }
      this.finishAssistants(run, turn, messages);
      if (!isActiveStatus(turn.status)) run.finishedTurns.add(turn.id);
    }
    return { messages, tools, argumentText: {}, queued: { steering: [], followUp: [] }, busy: false, activity: '' };
  }
  private turnError(turn: NativeTurn | undefined) {
    const error = turn && record(turn.error);
    return text(error?.message) ?? (typeof turn?.error === 'string' ? turn.error : undefined);
  }

  private displayInputs(inputs: unknown[]): DisplayBlock[] {
    const blocks: DisplayBlock[] = [];
    for (const raw of inputs) {
      const input = record(raw), type = text(input?.type);
      if (type === 'text' && typeof input?.text === 'string') blocks.push({ type: 'text', text: input.text });
      else if (type === 'image' && typeof input?.url === 'string') {
        const match = input.url.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
        if (match) blocks.push({ type: 'image', mimeType: match[1], data: match[2] });
        else blocks.push({ type: 'text', text: '[Image attachment]' });
      } else if (type === 'localImage') {
        const path = text(input?.path);
        const attachment = path ? basename(path) : '';
        // Keep first-page JSON small and do not read pixels while projecting history.
        const mimeType = path && relative(this.attachmentsDir, path) === attachment && attachmentType(attachment);
        if (mimeType) blocks.push({ type: 'image', mimeType, attachment });
        else blocks.push({ type: 'text', text: `[Image attachment: ${path ?? 'local file'}]` });
      } else if (type && type !== 'skill' && type !== 'mention') blocks.push({ type: 'text', text: `[${type} attachment]` });
    }
    return blocks;
  }
  private projectUser(display: DisplayBlock[], timestamp: number, entryId: string, inputs: unknown[]): UserMessage {
    const annotations: PromptAnnotation[] = [];
    const blocks = display.flatMap(block => {
      if (block.type !== 'text') return [block] as DisplayBlock[];
      const parsed = splitAnnotatedPrompt(block.text);
      if (parsed.annotations) annotations.push(...parsed.annotations);
      return parsed.message ? [{ type: 'text' as const, text: parsed.message }] : [];
    });
    const content = !blocks.length ? '' : blocks.length === 1 && blocks[0].type === 'text' ? blocks[0].text : blocks;
    const firstText = record(inputs.find(value => record(value)?.type === 'text'));
    const firstBlock = blocks.find(block => block.type === 'text');
    const capabilities = firstText && firstBlock ? restoreCapabilities(firstText, firstBlock.text) : [];
    return { role: 'user', content, timestamp, entryId, ...(annotations.length ? { annotations } : {}), ...(capabilities.length ? { capabilities } : {}) };
  }
  private userFromItem(run: Run, item: NativeItem, timestamp: number): UserMessage {
    const clientId = text(item.clientId);
    const local = clientId ? run.localUsers.get(clientId) : undefined;
    if (local) {
      local.displayed = true;
      const message = { ...local.message, entryId: item.id };
      return message;
    }
    const inputs = array(item.content);
    return this.projectUser(this.displayInputs(inputs), timestamp, item.id, inputs);
  }
  private async restoreImage(block: ImageBlock): Promise<PromptImage> {
    if ('data' in block) return { type: 'image', mimeType: block.mimeType, data: block.data };
    const file = await openCanvasAttachment(this.attachmentsDir, block.attachment);
    if (!file) throw new Conflict('An image attachment is unavailable. The original message was not changed.');
    try {
      return { type: 'image', mimeType: file.contentType, data: (await file.handle.readFile()).toString('base64') };
    } finally {
      await file.handle.close();
    }
  }

  private async readStoredImage(path: string): Promise<PromptImage | undefined> {
    const extension = extname(path).toLowerCase();
    const mimeType = extension === '.png' ? 'image/png' : extension === '.jpg' || extension === '.jpeg' ? 'image/jpeg' : extension === '.gif' ? 'image/gif' : extension === '.webp' ? 'image/webp' : undefined;
    if (!mimeType) return;
    const bytes = await readFile(path);
    return { type: 'image', mimeType, data: bytes.toString('base64') };
  }

  private toolShape(item: NativeItem): ToolShape | undefined {
    const duration = number(item.durationMs);
    if (item.type === 'commandExecution') {
      const status = text(item.status);
      return { name: 'bash', args: { command: text(item.command) ?? '', cwd: text(item.cwd) ?? '' }, output: text(item.aggregatedOutput) ?? '', details: item, status, durationMs: duration, isError: status === 'failed' || status === 'declined' || (number(item.exitCode) ?? 0) !== 0 };
    }
    if (item.type === 'fileChange') {
      const status = text(item.status), changes = array(item.changes);
      return { name: 'edit', args: { changes }, output: changes.length ? safeJson(changes) : '', details: item, status, durationMs: duration, isError: status === 'failed' || status === 'declined' };
    }
    if (item.type === 'mcpToolCall') {
      const status = text(item.status), server = text(item.server), tool = text(item.tool) ?? 'tool';
      const output = item.result === undefined || item.result === null ? (item.error === undefined || item.error === null ? '' : safeJson(item.error)) : safeJson(item.result);
      return { name: server ? `${server}.${tool}` : tool, ...(server ? { group: { integration: server } } : {}), args: item.arguments ?? {}, output, details: item, status, durationMs: duration, isError: status === 'failed' || item.error !== null && item.error !== undefined };
    }
    if (item.type === 'dynamicToolCall') {
      const status = text(item.status), namespace = text(item.namespace), tool = text(item.tool) ?? 'tool';
      const output = array(item.contentItems).map(value => {
        const content = record(value);
        return text(content?.text) ?? safeJson(value);
      }).join('\n');
      return { name: namespace ? `${namespace}.${tool}` : tool, args: item.arguments ?? {}, output, details: item, status, durationMs: duration, isError: status === 'failed' || item.success === false };
    }
    if (item.type === 'sleep') {
      // The native SleepItem's durationMs is the requested delay, not the
      // measured execution time. Lifecycle timestamps already time the call.
      return { name: 'sleep', args: { durationMs: duration }, output: '', details: item, isError: false };
    }
    if (item.type === 'webSearch') return { name: 'search', args: item, output: safeJson(item), details: item, isError: false };
    if (item.type === 'imageView') return { name: 'read', args: { path: text(item.path) ?? '' }, output: '', details: item, isError: false };
    if (item.type === 'functionCallOutput') return { name: text(item.name) ?? 'tool', args: { namespace: text(item.namespace) }, output: typeof item.output === 'string' ? item.output : safeJson(item.output), details: item, isError: false };
    if (item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity') return { name: text(item.tool) ?? item.type, args: item, output: safeJson(item), details: item, isError: false };
    // Keep newly introduced Codex work items visible instead of silently
    // dropping tool activity while the app-server protocol evolves.
    const status = text(item.status);
    return { name: item.type, args: item, output: typeof item.output === 'string' ? item.output : safeJson(item), details: item, status, durationMs: duration, isError: status === 'failed' || status === 'declined' || status === 'cancelled' };
  }

  private activate(run: Run) {
    this.active = run;
    this.view = run.view;
    this.historyRevision = run.historyRevision;
  }
  private detachRunning() {
    const run = this.active;
    if (!run || !run.view.transcript.busy) throw new Conflict('The active conversation is not running.');
    this.background.set(run.thread.id, run);
    this.active = undefined;
    this.publishRuns();
  }
  private interruptTurn(run: Run, turnId: string, timeoutMs?: number) {
    const requested = this.requestedInterrupts.get(run) ?? new Set<string>();
    requested.add(turnId);
    this.requestedInterrupts.set(run, requested);
    const params = { threadId: run.thread.id, turnId };
    return timeoutMs === undefined ? this.codex.request('turn/interrupt', params) : boundedCodexRequest(this.codex, 'turn/interrupt', params, timeoutMs);
  }

  private async disposeRun(run: Run, abort = false) {
    if (run.disposed) return;
    run.disposed = true;
    this.exitNotifications.cancel(run.thread.id);
    this.clearQueuedTurnWait(run);
    if (abort && run.activeTurnId) await this.interruptTurn(run, run.activeTurnId).catch(() => {});
    this.runs.delete(run.thread.id);
    this.background.delete(run.thread.id);
    this.publishWakes();
  }
  private async retireActive() {
    const run = this.active;
    this.active = undefined;
    if (run && (run.view.goalUnavailable || run.view.goal?.status === 'active' || this.exitNotifications.has(run.thread.id))) this.background.set(run.thread.id, run);
    else if (run) { this.rememberPreview(run); await this.disposeRun(run); }
  }
  private finishChange() {
    this.changing = false; this.holdingTranscript = false;
    this.publish('snapshot', this.snapshot());
    this.queuePreloads();
    for (const run of this.runs.values()) this.checkExit(run);
    for (const job of this.reviewJobs.values()) if (!job.run.view.transcript.busy) this.startReview(job.run);
  }
  private async rememberActive(folderId?: string) {
    const path = this.active?.key;
    if (!path) return;
    const next = await this.sessions.metadata.update(value => {
      if (!folderId) return { ...value, lastSession: path };
      const openFolders = new Set([folderId, ...folderAncestors(value.groups, folderId)]);
      return {
        ...value, lastSession: path, sessionGroups: { ...value.sessionGroups, [path]: folderId },
        groups: value.groups.map(folder => openFolders.has(folder.id) ? { ...folder, collapsed: false } : folder),
      };
    });
    this.publish('metadata', next);
  }

  async savePreferences(input: unknown) {
    const next: Preferences = validatePreferences(input);
    const store = this.sessions.metadata;
    const previous = store.get();
    const oldFolders = new Map(previous.groups.map(folder => [folder.id, folder.cwd]));
    const folderChanged = next.groups.some(folder => (oldFolders.get(folder.id) ?? undefined) !== folder.cwd);
    const membershipChanged = Object.keys(previous.sessionGroups).length !== Object.keys(next.sessionGroups).length ||
      Object.entries(next.sessionGroups).some(([key, folder]) => previous.sessionGroups[key] !== folder);
    const save = () => store.update(current => ({ ...current, ...next }));
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    if (!folderChanged && !membershipChanged) return save();
    this.changing = true;
    try {
      for (const folder of next.groups) {
        if (!folder.parentId && folder.cwd && folder.cwd !== oldFolders.get(folder.id)) {
          folder.cwd = await workingDirectory(folder.cwd, this.sessions.homeDirectory);
        }
      }
      const result = await save();
      this.publish('sessions-changed', null);
      return result;
    } finally { this.changing = false; this.queuePreloads(); }
  }

  async restoreLastSession() {
    // Never replace a conversation selected by another tab or race a new open.
    const path = this.sessions.metadata.get().lastSession;
    if (this.active || this.changing || !path) return { cwd: this.view.cwd, state: this.view.state };
    return this.open({ path });
  }

  async open(options: { path?: string; cwd?: string; settings?: NewChatSettings; folderId?: string }) {
    if (this.changing) throw new Conflict('A conversation change is already in progress.');
    if (this.active && this.submitting.has(this.active)) throw new Conflict('Wait for the submitted prompt to be accepted before switching.');
    if (options.path && options.path === this.active?.key) return { cwd: this.view.cwd, state: this.view.state };
    this.changing = true; this.holdingTranscript = true;
    try {
      if (options.path) {
        const target = await this.sessions.requireKnown(options.path);
        const existing = this.background.get(target.id);
        const preview = this.currentPreview(this.preloads, target) ?? this.currentPreview(this.previousPreviews, target);
        const warm = this.preloads.get(target.path);
        const warming = warm && this.samePreload(warm.item, target) ? warm.reading : undefined;
        if (!existing && preview) this.publish('session-preview', preview);
        // Keep the old session usable until the destination is authoritative.
        // A failed or stale warm preview never becomes the active session.
        let next = existing;
        if (!next || next.disposed) {
          const opening: OpeningNative = { id: target.id, notifications: [] };
          this.openingNative = opening;
          const canPage = !this.preloadDisabled;
          const cached = warm && this.samePreload(warm.item, target) ? warm.page : undefined;
          const first = canPage && !cached
            ? warming ?? this.readPreview(target, false).catch(() => undefined)
            : undefined;
          if (!preview && first) void first.then(value => this.showOpeningPreview(opening, value?.preview)).catch(() => {});
          try {
            const developerInstructions = await this.sessionInstructions(target);
            const resume = (excludeTurns: boolean) => this.codex.request<{ thread?: unknown }>('thread/resume', {
              threadId: target.id, developerInstructions, config: progressToolConfig, ...(excludeTurns ? { excludeTurns: true } : {}),
            });
            let response = await resume(canPage);
            let thread = nativeThread(response.thread);
            if (thread.id !== target.id) throw new Error('Codex returned the wrong conversation.');
            let page: NativePage | undefined;
            if (canPage && !array(thread.turns).length) {
              const updated = number(thread.updatedAt);
              const stale = () => opening.previewInvalidated || isActiveStatus(record(thread.status)?.type) ||
                (updated !== undefined && Math.round(updated * 1000) !== Date.parse(target.modified));
              const prefetched = cached ?? (await first)?.page;
              page = !stale() ? prefetched : undefined;
              if (stale()) this.preloads.delete(target.path);
              if (!page && !this.preloadDisabled) page = await this.readNativePage(target.id).catch(error => {
                if (error instanceof Error && /no rollout found/i.test(error.message)) return { turns: [] };
                throw error;
              });
              if (!page) {
                response = await resume(false);
                thread = nativeThread(response.thread);
                if (thread.id !== target.id) throw new Error('Codex returned the wrong conversation.');
              }
            }
            const cwd = await workingDirectory(thread.cwd);
            next = await this.makeRun(thread, cwd, developerInstructions, record(response) ?? {}, target.path, true, page);
          } finally { this.openingNative = undefined; }
        }
        if (this.active?.view.transcript.busy) this.detachRunning();
        else await this.retireActive();
        this.background.delete(target.id);
        this.activate(next);
      } else {
        const folder = options.folderId && this.sessions.metadata.get().groups.find(item => item.id === options.folderId);
        if (options.folderId && !folder) throw new Conflict('This folder no longer exists.');
        const cwd = await workingDirectory(folder ? folder.cwd ?? this.sessions.homeDirectory : expandPath(options.cwd || this.sessions.cwd));
        const settings = options.settings;
        if (settings?.model) {
          const { id, provider } = settings.model;
          const matches = (item: Model) => item.id === id && item.provider === provider;
          if (!(await this.modelSnapshot()).some(matches) && !(await this.newChatOptions(cwd)).models.some(matches)) {
            throw new Error('The selected model is no longer available.');
          }
        }
        const developerInstructions = await this.promptStore.build(this.codex, cwd, this.sessions.metadata.get(), options.folderId ?? UNSORTED);
        await this.sessions.rememberDirectory(cwd);
        const response = await this.codex.request<{ thread?: unknown }>('thread/start', {
          cwd, developerInstructions, ...(this.stopExitTool ? { dynamicTools: [exitTool] } : {}), ...(settings?.model ? { model: settings.model.id, modelProvider: settings.model.provider } : {}),
          config: { ...progressToolConfig, ...(settings?.thinkingLevel ? { model_reasoning_effort: settings.thinkingLevel } : {}) },
        });
        const thread = nativeThread(response.thread);
        await this.promptStore.save(thread.id, developerInstructions);
        const run = await this.makeRun(thread, cwd, developerInstructions, record(response) ?? {});
        if (this.active?.view.transcript.busy) this.detachRunning();
        else await this.retireActive();
        this.activate(run);
      }
      await this.rememberActive(options.path ? undefined : options.folderId);
      this.publish('sessions-changed', null);
      return { cwd: this.view.cwd, state: this.view.state };
    } finally { this.finishChange(); }
  }

  private async persistImages(images: PromptImage[] | undefined): Promise<{ input: Native[]; display: ImageBlock[] }> {
    if (!images?.length) return { input: [], display: [] };
    await mkdir(this.attachmentsDir, { recursive: true, mode: 0o700 });
    const input: Native[] = [], display: ImageBlock[] = [];
    for (const image of images) {
      const extension = image.mimeType === 'image/png' ? '.png' : image.mimeType === 'image/jpeg' ? '.jpg' : image.mimeType === 'image/gif' ? '.gif' : '.webp';
      const path = resolve(this.attachmentsDir, `${randomUUID()}${extension}`);
      await writeFile(path, Buffer.from(image.data, 'base64'), { mode: 0o600 });
      input.push({ type: 'localImage', path });
      display.push({ type: 'image', mimeType: image.mimeType, attachment: basename(path) });
    }
    return { input, display };
  }
  private async userInput(cwd: string, command: Extract<CanvasCommand, { type: 'prompt' }>): Promise<{ input: Native[]; message: UserMessage }> {
    const input: Native[] = [];
    const { message, annotations } = command.annotations?.length ? command : splitAnnotatedPrompt(command.message);
    const picks = await resolveCapabilities(this.codex, cwd, message, command.capabilities);
    const images = await this.persistImages(command.images);
    const wire = annotatedPrompt(message, annotations ?? []);
    if (wire) input.push({ type: 'text', text: wire, text_elements: picks.elements });
    input.push(...images.input, ...picks.inputs);
    const display: DisplayBlock[] = [ ...(message ? [{ type: 'text' as const, text: message }] : []), ...images.display ];
    const content: UserMessage['content'] = images.display.length ? display : message;
    return { input, message: { role: 'user', content, timestamp: Date.now(), ...(picks.tags.length ? { capabilities: picks.tags } : {}), ...(annotations?.length ? { annotations } : {}) } };
  }
  private showLocalUser(run: Run, clientId: string, turnId?: string, steeredAtMs?: number) {
    const local = run.localUsers.get(clientId);
    if (!local || local.displayed) return;
    local.displayed = true;
    local.message.workStartedAtMs = steeredAtMs ?? run.view.transcript.runStartedAt;
    if (steeredAtMs !== undefined) local.message.workSteered = true;
    if (turnId) this.sealAssistant(run, turnId);
    this.dispatch(run, { type: 'message_start', message: local.message });
    this.dispatch(run, { type: 'message_end', message: local.message });
  }
  private async sessionInstructions(target: SessionItem): Promise<string> {
    const saved = await this.promptStore.read(target.path);
    if (saved !== undefined) return saved;
    const metadata = this.sessions.metadata.get();
    // Older builds recorded delivery but not the historical folder text.
    // Only migrate the current chain for chats that actually received a folder
    // prompt (or have not started yet). Do not retroactively apply folder
    // defaults to an existing imported conversation that never received them.
    const previouslyPrompted = this.sessions.versions(target.path, metadata)
      .some(id => metadata.folderPromptSessions?.includes(id));
    const folderId = previouslyPrompted || !target.firstMessage
      ? (Object.hasOwn(metadata.sessionGroups, target.path) ? metadata.sessionGroups[target.path] : UNSORTED)
      : undefined;
    const instructions = await this.promptStore.build(this.codex, target.cwd, metadata, folderId);
    await this.promptStore.save(target.path, instructions);
    return instructions;
  }

  private async resumeAfterDisconnect(run: Run) {
    if (!run.nativeDetached) return;
    const epoch = this.transportEpoch;
    // Start a new transport only when the user takes the next action. Never
    // replay a prompt whose earlier admission or side effects are unknown.
    const response = await this.codex.request<{ thread?: unknown; model?: unknown; modelProvider?: unknown; reasoningEffort?: unknown }>('thread/resume',
      { threadId: run.thread.id, developerInstructions: run.developerInstructions, config: progressToolConfig, excludeTurns: true });
    const thread = nativeThread(response.thread);
    if (run.disposed || epoch !== this.transportEpoch || thread.id !== run.thread.id) throw new Conflict('Codex connection changed while resuming the conversation.');
    const turns = await this.lifecycleTurns(run);
    if (run.disposed || epoch !== this.transportEpoch) throw new Conflict('Codex connection changed while checking the conversation.');
    const latest = turns[0];
    const nativeStatus = record(thread.status)?.type;
    if ((!latest && isActiveStatus(nativeStatus)) || (latest && unrecordedInterruption(latest) && !isInactiveThreadStatus(nativeStatus))) {
      throw new Conflict('Codex reports active work but has not identified its turn. The message was not sent.');
    }
    if (latest && isActiveStatus(latest.status) && !isInactiveThreadStatus(record(thread.status)?.type)) this.startTurn(run, latest);
    const prior = turns.find(turn => turn.id === run.disconnectedTurnId);
    if (prior && confirmedHistoryTerminal(prior, isInactiveThreadStatus(nativeStatus))) await this.recoverTerminalTurn(run, await this.terminalItems(run, prior).catch(() => prior));
    if (epoch !== this.transportEpoch || run.disposed) throw new Conflict('Codex connection changed before sending the message.');
    run.thread = thread;
    run.modelId = text(response.model) ?? run.modelId;
    run.provider = text(response.modelProvider) ?? run.provider;
    run.effort = asThinking(response.reasoningEffort, run.effort);
    run.nativeDetached = false;
    run.disconnectedTurnId = undefined;
    this.refreshState(run);
  }

  private async submit(run: Run, command: Extract<CanvasCommand, { type: 'prompt' }>) {
    this.submitting.add(run);
    let admissionStarted = false;
    const admit = async <T>(method: string, params: unknown): Promise<T> => {
      admissionStarted = true;
      try { return await this.codex.request<T>(method, params); }
      catch (error) {
        // An explicit JSON-RPC rejection is a known failure; a disconnected
        // or timed-out request may have already reached the native server.
        if (error instanceof CodexRpcError && error.code !== undefined && error.code !== -32001) admissionStarted = false;
        throw error;
      }
    };
    try {
      await this.resumeAfterDisconnect(run);
      const value = await this.userInput(run.cwd, command);
      const clientUserMessageId = randomUUID();
      run.localUsers.set(clientUserMessageId, { message: value.message, displayed: false });
      // Re-check the actual native turn immediately before admission. A
      // browser can send while Canvas is still displaying a dead turn.
      if (run.view.transcript.busy) await this.reconcileBeforeAdmission(run);
      // A native interruption without a local stop may leave a stale loaded
      // session. Rejoin the same thread before the next explicit admission.
      await this.resumeAfterDisconnect(run);
      if (run.disposed || this.active !== run && !this.changing) throw new Conflict('The conversation changed. Try again.');
      const busy = run.view.transcript.busy;
      if (!busy) {
        run.preventQueueStart = false;
        run.awaitingQueuedTurn = false;
        this.clearQueuedTurnWait(run);
      }
      if (busy && command.streamingBehavior === 'followUp') {
        await admit('thread/queue/add', { threadId: run.thread.id, input: value.input, clientUserMessageId });
        // Codex owns advancement of this queue at the turn boundary. Retain
        // the run through its short idle handoff until turn/started arrives.
        run.awaitingQueuedTurn = true;
        await this.refreshQueue(run);
        return { disposition: 'followUp' };
      }
      // Codex can emit items before acknowledging a start or a steer. Place
      // the accepted prompt first, then replay those events in native order.
      const deferred: CodexNotification[] = [];
      run.submittingPromptEvents = deferred;
      let admittedTurn: NativeTurn | undefined;
      try {
        if (busy) {
          if (!run.activeTurnId) throw new Conflict('Codex has not reported the active turn yet. Try again in a moment.');
          const turnId = run.activeTurnId;
          const next = this.nextTurnSettings.get(run.key);
          if (next) {
            // Keep the selected settings for future turns as well as the next
            // model step of this turn. Do not admit the message if Codex can
            // no longer apply the active-turn update.
            await this.codex.request('thread/settings/update', { threadId: run.thread.id,
              ...(next.model ? { model: next.model.id } : {}), ...(next.effort ? { effort: next.effort } : {}) });
            const result = await this.codex.request<{ status: string }>('turn/settings/update', { threadId: run.thread.id, turnId,
              ...(next.model ? { model: next.model.id } : {}), ...(next.effort ? { effort: next.effort } : {}) });
            if (result.status !== 'applied') throw new Conflict('The active turn ended before the selected settings could be applied. Send the message again.');
          }
          const response = await admit<{ turnId?: string }>('turn/steer', { threadId: run.thread.id, expectedTurnId: turnId, input: value.input, clientUserMessageId });
          run.activeTurnId = response.turnId ?? run.activeTurnId;
          if (next) {
            if (next.model) { run.modelId = next.model.id; run.provider = next.model.provider; }
            if (next.effort) run.effort = next.effort;
            if (this.nextTurnSettings.get(run.key) === next) this.nextTurnSettings.delete(run.key);
            this.refreshState(run);
          }
          // This starts a visible work segment, not a new Codex turn. Prefer
          // an exact native echo already buffered during admission.
          const echo = deferred.find(event => event.method === 'item/started' && nativeItem(event.params.item)?.clientId === clientUserMessageId);
          const acceptedAtMs = number(echo?.params.startedAtMs) ?? Date.now();
          this.showLocalUser(run, clientUserMessageId, run.activeTurnId, acceptedAtMs);
          return { disposition: 'steered' };
        }
        const next = run.queued.length ? undefined : this.nextTurnSettings.get(run.key);
        const response = await admit<{ turn?: unknown }>('turn/start', {
          threadId: run.thread.id, input: value.input, clientUserMessageId, summary: 'auto',
          ...(next?.model ? { model: next.model.id } : {}), ...(next?.effort ? { effort: next.effort } : {}),
        });
        const turn = nativeTurn(response.turn);
        admittedTurn = turn;
        if (next) {
          if (next.model) { run.modelId = next.model.id; run.provider = next.model.provider; }
          if (next.effort) run.effort = next.effort;
          // Another client may have chosen settings for a later turn while
          // this admission was in flight. Only consume the admitted selection.
          if (this.nextTurnSettings.get(run.key) === next) this.nextTurnSettings.delete(run.key);
          this.refreshState(run);
        }
        run.hasStarted = true;
        if (turn) this.startTurn(run, turn);
        this.showLocalUser(run, clientUserMessageId, turn?.id);
        return { disposition: 'sent' };
      } finally {
        run.submittingPromptEvents = undefined;
        for (const notification of deferred) this.handleNotification(run, notification);
        if (admittedTurn && isTerminalStatus(admittedTurn.status)) this.recoverTerminalTurn(run, admittedTurn);
      }
    } catch (error) {
      if (admissionStarted) throw new PromptAdmissionUncertain(error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.submitting.delete(run);
      void this.reconcileLifecycle(run);
      this.checkExit(run);
    }
  }
  warmBackgroundModel() {
    const { notePolishEnabled } = this.sessions.metadata.get();
    if (notePolishEnabled === true) void this.textWorker.warmup();
  }

  async polishNotes(text: string, signal: AbortSignal) {
    return polishNote((prompt, schema) => this.textWorker.run(prompt, schema, signal), text);
  }

  // Native goal and turn terminal events can arrive in either order. Changing
  // eligibility on the existing unread receipt releases it without inventing
  // a new completion, and an in-flight goal waits for the actual turn end.
  private async updateGoalNotification(path: string, suppressed: boolean) {
    const next = await this.sessions.metadata.update(metadata => {
      const old = metadata.sessionActivity?.[path];
      if (!old || !!old.notificationSuppressed === suppressed) return metadata;
      const { notificationSuppressed: _previous, ...receipt } = old;
      return { ...metadata, sessionActivity: { ...metadata.sessionActivity,
        [path]: { ...receipt, ...(suppressed ? { notificationSuppressed: true } : {}) } } };
    });
    this.publish('metadata', next);
  }

  private publishGoal(run: Run) {
    if (run === this.active && !this.holdingTranscript) this.publish('goal', {
      threadId: run.key, goal: run.view.goal ?? null, goalUnavailable: !!run.view.goalUnavailable,
    });
  }

  private async refreshGoal(run: Run) {
    if (run.disposed || run.goalLoading || this.stopped) return;
    run.goalLoading = true;
    const version = run.goalVersion;
    const epoch = this.transportEpoch;
    const current = () => !run.disposed && !this.stopped && run.goalVersion === version;
    try {
      const value = await boundedCodexRequest<{ goal: ThreadGoal | null }>(this.codex, 'thread/goal/get', { threadId: run.thread.id }, 2_500)
        .catch(error => { if (unavailableGoalApi(error)) return { goal: null }; throw error; });
      if (value.goal !== null && value.goal?.threadId !== run.thread.id) throw new Error('Invalid goal response.');
      if (!current()) return;
      if (this.transportEpoch !== epoch) throw new Error('Codex connection changed during goal lookup.');
      if (run.hydrating) {
        run.view.goal = value.goal ? { ...value.goal, threadId: run.key } : null;
        run.view.goalUnavailable = false;
      } else this.applyGoal(run, value.goal, true);
    } catch {
      if (current()) {
        run.view.goalUnavailable = true;
        this.publishGoal(run);
      }
    } finally { run.goalLoading = false; }
  }

  private applyGoal(run: Run, goal: ThreadGoal | null, recovered = false) {
    if (run.disposed || (goal && goal.threadId !== run.thread.id)) return;
    const previousSuppressed = suppressGoalNotification(run.view.goal?.status);
    const suppressed = suppressGoalNotification(goal?.status);
    run.goalVersion++;
    run.view.goal = goal ? { ...goal, threadId: run.key } : null;
    run.view.goalUnavailable = false;
    this.publishGoal(run);
    if (!recovered && previousSuppressed !== suppressed && (suppressed || !run.view.transcript.busy && !run.activeTurns.size)) {
      void this.updateGoalNotification(run.key, suppressed).catch(error => this.error(error));
    }
    if (goal?.status !== 'active' && this.background.get(run.thread.id) === run && !run.view.transcript.busy && !this.exitNotifications.has(run.thread.id)) {
      void this.disposeRun(run);
      this.publishRuns();
    }
    this.checkExit(run);
  }

  private async changeGoal(run: Run, change: GoalAction) {
    if (run.view.goalUnavailable) throw new Conflict('Goal status is unavailable. Wait for Canvas to reconnect to the goal.');
    const threadId = run.thread.id;
    if (this.updateSleeps.has(threadId)) await this.forgetUpdateSleep(threadId);
    const version = run.goalVersion;
    const common = { threadId, origin: 'user' };
    if (change.action === 'clear') {
      const result = await this.codex.request<{ cleared: boolean }>('thread/goal/clear', common);
      if (run.goalVersion === version && result.cleared) this.applyGoal(run, null);
      return;
    }
    // Retry is a status-only request on a completed goal. Keep the objective,
    // recorded counters and budget in Codex; never clear/recreate the goal or
    // start a separate turn. Reject stale clicks rather than retrying another
    // goal after the conversation or objective has changed.
    const retry = change.action === 'retry';
    if (retry && run.view.goal?.status !== 'complete') throw new Conflict('Only a completed goal can be retried.');
    // A resumed native Goal can start the next turn itself.
    if (change.action === 'resume' || (change.action === 'set' && !run.view.goal)) run.preventQueueStart = false;
    const params = change.action === 'set'
      ? { ...common, objective: change.objective }
      : { ...common, status: change.action === 'pause' ? 'paused' : 'active' };
    if (change.action === 'set' || change.action === 'resume' || retry) {
      await this.resumeAfterDisconnect(run);
      if (run.disposed || this.active !== run) throw new Conflict('The active conversation changed. Try again.');
      if (retry) {
        if (run.goalVersion !== version || run.view.goal?.status !== 'complete') throw new Conflict('The goal changed. Try again.');
        run.preventQueueStart = false;
      }
    }
    const result = await this.codex.request<{ goal: ThreadGoal }>('thread/goal/set', params);
    if (run.goalVersion === version && result.goal) this.applyGoal(run, result.goal);
  }

  async command(sessionId: string, command: CanvasCommand) {
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    const run = this.active;
    if (!run || run.disposed) throw new Conflict('Codex is not running. Resume or create a conversation.');
    if (run.key !== sessionId) throw new Conflict('The active conversation changed in another tab. Please try again.');
    if (command.type === 'prompt') {
      const model = (command.streamingBehavior !== 'followUp' && (run.view.transcript.busy || !run.queued.length) && this.nextTurnSettings.get(run.key)?.model) || this.modelFor(run);
      if (command.images?.length && model?.input && !model.input.includes('image')) throw new Conflict('This model does not accept images. Choose an image-capable model first.');
      if (this.submitting.has(run)) throw new Conflict('A prompt is already being submitted.');
      if (command.streamingBehavior !== 'followUp') this.reviewInputChanged(run);
      try {
        return await this.submit(run, command);
      } finally {
        if (!run.view.transcript.busy) this.startReview(run);
      }
    }
    switch (command.type) {
      case 'goal': return this.changeGoal(run, command);
      case 'cancel_background': return this.cancelBackground(run, command.itemId);
      case 'abort':
        if (this.updateSleeps.has(run.thread.id)) await this.forgetUpdateSleep(run.thread.id);
        // Do not let a just-completed turn start one more native follow-up while
        // the user is stopping the conversation.
        run.preventQueueStart = true;
        run.exitEpoch = (run.exitEpoch ?? 0) + 1;
        this.exitNotifications.cancel(run.thread.id);
        this.publishWakes();
        await this.clearQueue(run);
        if (run.activeTurnId) await this.interruptTurn(run, run.activeTurnId);
        return;
      case 'get_available_models': {
        const models = await this.modelSnapshot();
        if (!run.view.state?.model && this.modelFor(run)) this.refreshState(run);
        return { models };
      }
      case 'get_available_thinking_levels':
        await this.modelSnapshot();
        return { levels: this.levelsFor(run), reviewLevels: this.nextReviewLevels(run) };
      case 'set_model': {
        const model = (await this.modelSnapshot()).find(value => value.provider === command.provider && value.id === command.modelId) ?? (await this.modelSnapshot()).find(value => value.id === command.modelId);
        if (!model) throw new Error(`Model not found: ${command.provider}/${command.modelId}`);
        if (run.disposed || this.active !== run) throw new Conflict('The active conversation changed. Try again.');
        if (this.shouldStageSettings(run)) {
          const native = this.nativeModel(model);
          const fallback = asThinking(native?.defaultReasoningEffort, run.effort);
          const previous = this.nextTurnSettings.get(run.key)?.effort ?? run.effort;
          const effort = this.availableLevels(native, fallback).includes(previous) ? previous : fallback;
          this.stageSettings(run, { model, effort });
          return model;
        }
        await this.codex.request('thread/settings/update', { threadId: run.thread.id, model: model.id });
        run.modelId = model.id; run.provider = model.provider;
        this.refreshState(run);
        return model;
      }
      case 'set_thinking_level':
        if (this.shouldStageSettings(run)) { this.stageSettings(run, { effort: command.level }); return; }
        await this.codex.request('thread/settings/update', { threadId: run.thread.id, effort: command.level });
        run.effort = command.level;
        this.dispatch(run, { type: 'thinking_level_changed', level: command.level });
        this.refreshState(run);
        return;
      default:
        throw new Error('Unsupported browser command.');
    }
  }

  private async refreshQueue(run: Run): Promise<QueuedSubmission[]> {
    // Queue-change notifications may arrive faster than list responses. Only
    // apply the newest snapshot so an older response cannot resurrect a
    // follow-up that Codex has already started or removed.
    const version = ++run.queueVersion;
    const submissions = await this.loadQueue(run.thread.id);
    if (run.disposed || version !== run.queueVersion) return run.queued;
    this.publishQueue(run, submissions);
    return submissions;
  }
  private async registerExit(threadId: string | undefined, params: Native) {
    const run = threadId ? this.runs.get(threadId) : undefined;
    const turnId = text(params.turnId), args = record(params.arguments), sessionId = exitSessionId(args?.session_id);
    if (!threadId || !run || run.disposed || this.stopped || run.preventQueueStart || !turnId || !run.activeTurns.has(turnId) ||
        !args || Object.keys(args).length !== 1 || !sessionId) {
      return exitToolResult(false, 'Use the session ID returned by a native background command in this conversation.');
    }
    this.exitNotifications.begin(threadId);
    try {
      let cursor: unknown = null;
      // The terminal list is read-only; do not trust model-supplied process or item IDs.
      for (let page = 0; page < 4; page++) {
        const response = await this.codex.request<{ data?: unknown; nextCursor?: unknown }>('thread/backgroundTerminals/list', { threadId, cursor, limit: 50 });
        if (run.disposed || this.stopped || run.preventQueueStart || !run.activeTurns.has(turnId)) break;
        if (this.exitNotifications.register(threadId, turnId, sessionId, response.data)) {
          this.publishWakes();
          return exitToolResult(true, 'Registered. Canvas will notify you after the command finishes and this conversation is idle.');
        }
        cursor = response.nextCursor;
        if (!cursor) break;
      }
      return exitToolResult(false, 'Canvas could not find that native background command, or there are too many commands registered.');
    } catch {
      return exitToolResult(false, 'This Codex connection does not provide background command tracking.');
    }
  }

  private async cancelBackground(run: Run, itemId: string) {
    const threadId = run.thread.id;
    const watch = this.exitNotifications.beginCancellation(threadId, itemId);
    if (!watch) throw new Conflict('That background command is no longer pending or is already stopping.');
    this.publishWakes();
    let terminated = false;
    let error: unknown;
    try {
      if (!watch.completed) {
        // Resolve only a previously registered native item in this exact
        // conversation. Never use a browser-supplied PID or a shell kill.
        const result = await boundedCodexRequest<{ terminated?: boolean }>(this.codex, 'thread/backgroundTerminals/terminate',
          { threadId, processId: watch.sessionId }, 5_000);
        terminated = result.terminated === true;
      }
    } catch (cause) { error = cause; }
    const cancelled = this.exitNotifications.finishCancellation(threadId, watch, terminated);
    if (!run.view.transcript.busy && !run.activeTurns.size) this.exitNotifications.end(threadId);
    this.publishWakes();
    this.checkExit(run);
    if (this.background.get(threadId) === run && !run.view.transcript.busy && !run.activeTurns.size &&
        !run.view.goalUnavailable && run.view.goal?.status !== 'active' && !this.exitNotifications.has(threadId) && !run.queued.length &&
        !run.awaitingQueuedTurn && !this.exitChecks.has(run)) void this.disposeRun(run);
    if (!cancelled) throw new Conflict(error ? 'Codex could not confirm that the background command stopped.' : 'Codex did not terminate the background command.');
  }

  private canAdmitExit(run: Run) {
    return !this.stopped && !this.changing && !run.disposed && !run.hydrating && !run.preventQueueStart &&
      !run.view.transcript.busy && !run.activeTurns.size && !run.awaitingQueuedTurn && !run.queued.length &&
      !run.restoring.size && !this.submitting.has(run) && !run.view.goalUnavailable && run.view.goal?.status !== 'active' &&
      !this.sessions.metadata.get().archivedSessions?.includes(run.key);
  }

  private checkExit(run: Run) {
    const threadId = run.thread.id;
    if (!this.canAdmitExit(run) || !this.exitNotifications.ready(threadId)) return;
    if (this.exitChecks.has(run)) { this.exitCheckAgain.add(run); return; }
    this.exitChecks.add(run);
    const epoch = run.exitEpoch;
    void (async () => {
      const [queue, native, goal] = await Promise.all([
        this.loadQueue(threadId),
        this.codex.request<{ thread?: unknown }>('thread/read', { threadId, includeTurns: false }),
        this.codex.request<{ goal?: ThreadGoal | null }>('thread/goal/get', { threadId }),
      ]);
      const thread = record(native.thread);
      if (epoch !== run.exitEpoch || !this.canAdmitExit(run) || queue.length || thread?.id !== threadId ||
          record(thread.status)?.type !== 'idle' || goal.goal?.status === 'active') return;
      // turn/start may steer an existing turn on 0.172. Native queue admission
      // is the non-interrupting primitive, including when a new user turn wins
      // a race after the idle check. Never retry an ambiguous admission.
      const exits = this.exitNotifications.take(threadId);
      if (!exits.length) return;
      this.submitting.add(run);
      try {
        const response = await this.codex.request<{ queuedSubmission?: unknown }>('thread/queue/add', {
          threadId, input: exitCallbackInput(exits), clientUserMessageId: exitCallbackId(randomUUID()),
        });
        const cancelled = run.preventQueueStart || epoch !== run.exitEpoch || run.disposed || this.stopped;
        if (!run.activeTurns.size && !cancelled) {
          run.awaitingQueuedTurn = true;
          this.clearQueuedTurnWait(run);
          run.queueWaitTimer = setTimeout(() => { void this.queueStartTimedOut(run); }, 15_000);
          run.queueWaitTimer.unref();
        }
        if (cancelled && !this.stopped && !run.disposed) {
          const id = text(record(response.queuedSubmission)?.id);
          if (id) await this.codex.request('thread/queue/delete', { threadId, queuedSubmissionId: id }).catch(() => {});
        }
      } finally {
        this.submitting.delete(run);
      }
    })().catch(() => {
      // No automatic retries after transport or unsupported-method errors.
      // Drop outstanding work rather than retaining a run that cannot wake.
      this.exitNotifications.cancel(threadId);
    }).finally(() => {
        this.exitChecks.delete(run);
        this.exitNotifications.end(threadId);
        this.publishWakes();
        if (this.exitCheckAgain.delete(run)) this.checkExit(run);
        if (this.background.get(threadId) === run && !run.view.transcript.busy && !run.activeTurns.size &&
            !run.view.goalUnavailable && run.view.goal?.status !== 'active' && !this.exitNotifications.has(threadId) && !run.queued.length &&
            !run.awaitingQueuedTurn) {
          void this.disposeRun(run);
        }
      });
  }

  private async loadQueue(threadId: string) {
    const submissions: QueuedSubmission[] = [];
    let cursor: unknown = null;
    for (let pages = 0; ; pages++) {
      if (pages > 1000) throw new Error('Codex returned too many pending follow-ups.');
      const response = await boundedCodexRequest<{ data?: unknown[]; nextCursor?: unknown }>(this.codex, 'thread/queue/list', { threadId, cursor }, 5_000);
      for (const raw of response.data ?? []) {
        const value = record(raw), id = value && text(value.id);
        if (value && id) submissions.push(value as QueuedSubmission);
      }
      cursor = response.nextCursor;
      if (!cursor) break;
    }
    return submissions;
  }
  private publishQueue(run: Run, submissions: QueuedSubmission[]) {
    run.queued = submissions;
    this.publishWakes();
    const followUp = submissions.filter(submission => !isExitCallback(submission.clientUserMessageId, submission.input)).map(({ id, input }) => ({
      id,
      text: array(input).map(raw => {
        const item = record(raw);
        return item?.type === 'text' && typeof item.text === 'string' ? item.text : item?.type === 'skill' || item?.type === 'mention' ? '' : '[Attachment]';
      }).join('\n').trim(),
    }));
    this.dispatch(run, { type: 'queue_update', steering: [], followUp });
    this.refreshState(run);
    this.checkExit(run);
  }
  private async queuedDraft(submission: QueuedSubmission): Promise<{ message: string; images: PromptImage[]; capabilities?: CapabilityTag[] }> {
    const unavailable = () => new Conflict('This follow-up contains an attachment or input Canvas cannot restore. It is still queued.');
    const messages: string[] = [], images: PromptImage[] = [], capabilities: CapabilityTag[] = [];
    let total = 0;
    for (const raw of array(submission.input)) {
      const item = record(raw);
      if (item?.type === 'text' && typeof item.text === 'string') {
        const offset = messages.length ? messages.join('\n').length + 1 : 0;
        capabilities.push(...restoreCapabilities(item, item.text).map(tag => ({ ...tag, start: tag.start + offset, ...(tag.argumentEnd !== undefined ? { argumentEnd: tag.argumentEnd + offset } : {}) })));
        messages.push(item.text); continue;
      }
      if (item && capabilities.some(tag => tag.name === item.name && (tag.kind === 'skill' ? item.type === 'skill' && tag.id === item.path : item.type === 'mention' && 'plugin://' + tag.id === item.path))) continue;
      if (images.length >= 6) throw unavailable();
      if (item?.type === 'localImage' && typeof item.path === 'string' && isInside(this.attachmentsDir, item.path)) {
        // Never open arbitrary paths from a Codex thread. Resolve the actual
        // path as well as the requested name to reject escaping symlinks.
        const image = await (async () => {
          const root = await realpath(this.attachmentsDir);
          const full = await realpath(item.path as string);
          if (!isInside(root, full)) return;
          const info = await stat(full);
          if (!info.isFile() || info.size > IMAGE_BYTES || total + info.size > IMAGE_TOTAL_BYTES) return;
          return this.readStoredImage(full);
        })().catch(() => undefined);
        if (!image) throw unavailable();
        images.push(image);
        total += Buffer.from(image.data, 'base64').length;
      } else if (item?.type === 'image' && typeof item.url === 'string') {
        // Inline pixels are safe to restore without network access.
        const match = item.url.match(/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
        if (!match || match[2].length > Math.ceil(IMAGE_BYTES / 3) * 4) throw unavailable();
        images.push({ type: 'image', mimeType: match[1], data: match[2] });
        total += Buffer.from(match[2], 'base64').length;
      } else throw unavailable();
      if (total > IMAGE_TOTAL_BYTES) throw unavailable();
    }
    const message = messages.join('\n');
    if (Buffer.byteLength(message) > 1024 * 1024 || (!message.trim() && !images.length)) throw unavailable();
    try { return { message, images: promptImages(images) ?? [], ...(capabilities.length ? { capabilities } : {}) }; }
    catch { throw unavailable(); }
  }
  private async clearQueue(run: Run): Promise<QueuedSubmission[]> {
    this.clearQueuedTurnWait(run);
    run.awaitingQueuedTurn = false;
    const submissions = await this.refreshQueue(run).catch(() => [...run.queued]);
    // An idle handoff can start a submission between list and delete. Treat a
    // missing native entry as already started, not as an abort failure; the
    // turn/started handler interrupts that race when stopping.
    const removed = (await Promise.all(submissions.map(async submission => {
      try {
        await this.codex.request('thread/queue/delete', { threadId: run.thread.id, queuedSubmissionId: submission.id });
        return submission;
      } catch { return undefined; }
    }))).filter((submission): submission is QueuedSubmission => !!submission);
    run.queueVersion++;
    this.publishQueue(run, []);
    return removed;
  }
  async dequeue(sessionId: string, submissionId: string) {
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    const run = this.active;
    if (!run || run.key !== sessionId) throw new Conflict('The active conversation changed in another tab. Please try again.');
    if (run.restoring.has(submissionId)) throw new Conflict('Canvas is already restoring this follow-up.');
    run.restoring.add(submissionId);
    try {
      const submission = (await this.refreshQueue(run)).find(entry => entry.id === submissionId);
      if (!submission) throw new Conflict('This follow-up has already started or been removed.');
      const draft = await this.queuedDraft(submission);
      if (this.changing || this.active !== run) throw new Conflict('The active conversation changed in another tab. Please try again.');
      const activeTurnId = run.activeTurnId;
      try {
        await this.codex.request('thread/queue/delete', { threadId: run.thread.id, queuedSubmissionId: submissionId });
      } catch {
        throw new Conflict('Could not remove this follow-up from the queue. It may have already started.');
      }
      // Send the recovered draft even if fetching a new queue snapshot fails.
      if (!run.disposed) {
        run.queueVersion++;
        this.publishQueue(run, run.queued.filter(entry => entry.id !== submissionId));
        const remaining = await this.refreshQueue(run).catch(() => undefined);
        // A running turn can now finish normally if the final pending item
        // was restored. Never clear the hand-off flag once the original turn
        // has ended: Codex could already be starting a different submission.
        if (remaining?.length === 0 && activeTurnId && run.activeTurnId === activeTurnId && run.activeTurns.has(activeTurnId)) {
          run.awaitingQueuedTurn = false;
          this.clearQueuedTurnWait(run);
        }
      }
      return draft;
    } finally {
      run.restoring.delete(submissionId);
    }
  }

  async setReviewThinkingLevel(sessionId: string, level: ThinkingLevel | null) {
    const run = this.active;
    if (!run || run.disposed || run.key !== sessionId || this.changing) throw new Conflict('The conversation changed. Try again.');
    const update = {};
    this.reviewSettingChanges.set(sessionId, update);
    const current = () => this.reviewSettingChanges.get(sessionId) === update && this.active === run && !this.changing && !run.disposed;
    try {
      if (level !== null) {
        await this.modelSnapshot();
        if (!this.nextReviewLevels(run).includes(level)) throw new Error('Choose a thinking level supported by the conversation model.');
      }
      if (!current()) throw new Conflict('The conversation changed. Try again.');
      this.cancelReviews(sessionId);
      const metadata = await this.sessions.metadata.update(value => current() ? ({
        ...value, sessionReviews: { ...value.sessionReviews, [sessionId]: {
          ...(level !== null ? { thinkingLevel: level } : {}),
          annotations: value.sessionReviews?.[sessionId]?.annotations ?? [],
        } },
      }) : value);
      if (current()) {
        // Discard any job queued from the old setting while the write settled.
        this.cancelReviews(sessionId);
        this.publish('metadata', metadata);
      }
      return metadata;
    } finally {
      if (this.reviewSettingChanges.get(sessionId) === update) this.reviewSettingChanges.delete(sessionId);
    }
  }

  private cancelReviews(key: string) {
    const job = this.reviewJobs.get(key);
    this.reviewJobs.delete(key);
    job?.controller?.abort();
  }

  private reviewInputChanged(run: Run) {
    const job = this.reviewJobs.get(run.key);
    if (!job || job.run.thread.id !== run.thread.id) return;
    job.run = run;
    job.generation++;
    job.controller?.abort();
  }

  private collectReview(run: Run, turn: NativeTurn) {
    const preferred = this.sessions.metadata.get().sessionReviews?.[run.key]?.thinkingLevel;
    const id = text(turn.model) ?? run.modelId;
    if (this.reviewSettingChanges.has(run.key) || !preferred || !id) return;
    // Use the model that produced this reply, not the next model selected
    // while it was generating. A later reply may use a different model.
    const identity = { id, provider: text(turn.modelProvider) ?? run.provider };
    const effort = effectiveReviewLevel(preferred, this.reviewLevelsFor(identity, asThinking(turn.reasoningEffort, run.effort)));
    if (!effort) return;
    const model = { ...identity, effort };
    let job = this.reviewJobs.get(run.key);
    if (!job || job.run.thread.id !== run.thread.id) {
      this.cancelReviews(run.key);
      job = { run, pending: new Map(), generation: 0 };
      this.reviewJobs.set(run.key, job);
    }
    job.run = run;
    for (const segment of run.assistants.get(turn.id) ?? []) {
      for (const block of segment.message.content) {
        if (block.type === 'text' && block.itemId && block.text.trim()) job.pending.set(block.itemId, { body: block.text, model });
      }
    }
  }

  private async reviewHistory(threadId: string, signal: AbortSignal) {
    const pages: NativeTurn[][] = [], cursors = new Set<string>();
    let cursor: string | undefined, bytes = 0;
    const inputItem = (item: NativeItem) => !['reasoning', 'plan', 'hookPrompt', 'contextCompaction', 'enteredReviewMode', 'exitedReviewMode'].includes(item.type);
    const clean = (turns: NativeTurn[]) => turns.map(({ id, status, items }) => ({
      id, status, items: array(items).map(nativeItem).filter((item): item is NativeItem => !!item && inputItem(item)),
    }));
    // Images are counted independently. They are not loaded from arbitrary
    // paths or fetched over the network for review.
    const textSize = (turns: NativeTurn[]) => Buffer.byteLength(JSON.stringify(clean(turns), (key, value) =>
      key === 'url' && typeof value === 'string' && value.startsWith('data:image/') ? '[image]' : value));
    do {
      signal.throwIfAborted();
      let response: { data?: unknown[]; nextCursor?: unknown };
      try {
        response = await boundedCodexRequest(this.codex, 'thread/turns/list', {
          threadId, limit: 30, sortDirection: 'desc', itemsView: 'full', ...(cursor ? { cursor } : {}),
        }, 8_000, signal);
      } catch (error) {
        if (cursor || signal.aborted || !(error instanceof Error) || !/method not found|unknown method|does not implement|unsupported method/i.test(error.message)) throw error;
        const fallback = await boundedCodexRequest<{ thread?: unknown }>(this.codex, 'thread/read', { threadId, includeTurns: true }, 8_000, signal);
        if (!Array.isArray(record(fallback.thread)?.turns)) throw new Error('No review transcript.');
        return clean(array(record(fallback.thread)?.turns).map(nativeTurn).filter((value): value is NativeTurn => !!value));
      }
      if (!Array.isArray(response.data)) throw new Error('No review transcript.');
      const turns = response.data.map(value => nativeTurn(record(value)?.turn ?? value)).filter((value): value is NativeTurn => !!value).reverse();
      bytes += textSize(turns);
      if (bytes > reviewSnapshotLimit) throw new Error('Review transcript too large.');
      pages.unshift(turns);
      cursor = text(response.nextCursor) || undefined;
      if (cursor && cursors.has(cursor)) throw new Error('Repeated review history cursor.');
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return clean(pages.flat());
  }

  private startReview(run: Run) {
    const key = run.key, job = this.reviewJobs.get(key);
    const level = this.sessions.metadata.get().sessionReviews?.[key]?.thinkingLevel;
    if (!level || !job || job.run.thread.id !== run.thread.id || job.controller || !job.pending.size || this.stopped || this.changing || this.submitting.has(run)) return;
    const controller = new AbortController(), generation = job.generation;
    const model = job.pending.values().next().value!.model;
    const candidates = new Map([...job.pending].flatMap(([id, entry]) =>
      entry.model.id === model.id && entry.model.provider === model.provider && entry.model.effort === model.effort ? [[id, entry.body] as const] : []));
    job.controller = controller;
    const current = () => !this.stopped && !controller.signal.aborted && this.reviewJobs.get(key) === job && job.generation === generation;
    void (async () => {
      const history = await this.reviewHistory(run.thread.id, controller.signal);
      const prior = this.sessions.metadata.get().sessionReviews?.[key]?.annotations ?? [];
      if (!current()) return;
      const native = new Map(history.flatMap(turn => turn.items.flatMap(item => item.type === 'agentMessage' && typeof item.text === 'string' ? [[item.id, item.text] as const] : [])));
      // Prefer exact committed text, retaining an interrupted item that only
      // exists in the live Canvas transcript. New user inputs invalidate this
      // whole attempt before publication, not the earlier target IDs.
      for (const [id, body] of candidates) if (native.get(id)?.includes(body)) candidates.set(id, native.get(id)!);
      const images: string[] = [];
      let imageBytes = 0;
      const modalities = array(this.nativeModel(model)?.inputModalities);
      const supportsImages = !modalities.length || modalities.includes('image');
      for (const { items } of history) for (const item of items) {
        if (item.type !== 'userMessage') continue;
        const content = [];
        for (const raw of array(item.content)) {
          const input = record(raw);
          if (input?.type !== 'image' && input?.type !== 'localImage') { content.push(raw); continue; }
          const display = supportsImages && this.displayInputs([input]).find(block => block.type === 'image');
          const image = display && images.length < 12 && imageBytes < IMAGE_TOTAL_BYTES
            ? await this.restoreImage(display).catch(() => undefined) : undefined;
          if (image && imageBytes + Buffer.byteLength(image.data, 'base64') <= IMAGE_TOTAL_BYTES) {
            imageBytes += Buffer.byteLength(image.data, 'base64');
            images.push(`data:${image.mimeType};base64,${image.data}`);
            content.push({ type: 'image', suppliedImage: images.length });
          } else content.push({ type: 'image', unavailable: true });
          if (!current()) return;
        }
        item.content = content;
      }
      const prompt = JSON.stringify({ transcript: history, visibleReplyTargets: [...candidates].map(([itemId, body]) => ({ itemId, text: body })), priorAnnotations: prior });
      const raw = await this.textWorker.runReview(prompt, reviewSchema, model, controller.signal, images);
      if (!current()) return;
      const annotations = reviewResults(raw, candidates).filter(note => !prior.some(old => old.itemId === note.itemId && old.quote === note.quote));
      if (!annotations.length) return;
      let written = false;
      const next = await this.sessions.metadata.update(metadata => {
        const previous = metadata.sessionReviews?.[key];
        if (!current() || previous?.thinkingLevel !== level ||
            metadata.archivedSessions?.includes(key)) return metadata;
        written = true;
        return { ...metadata, sessionReviews: { ...metadata.sessionReviews, [key]: { ...previous, annotations: [...previous.annotations, ...annotations] } } };
      });
      if (written && current()) this.publish('metadata', next);
      else if (written) {
        // Metadata writes yield to disk I/O. Revoke an unpublished result if
        // new input or a Review settings change landed during the write.
        await this.sessions.metadata.update(metadata => {
          const previous = metadata.sessionReviews?.[key];
          return previous ? { ...metadata, sessionReviews: { ...metadata.sessionReviews, [key]: {
            ...previous, annotations: previous.annotations.filter(old => !annotations.some(note =>
              note.itemId === old.itemId && note.quote === old.quote && note.comment === old.comment)),
          } } } : metadata;
        });
      }
    })().catch(() => { /* Review never blocks or interrupts the main conversation. */ }).finally(() => {
      if (current()) for (const id of candidates.keys()) job.pending.delete(id);
      job.controller = undefined;
      if (this.reviewJobs.get(key) !== job) return;
      if (!job.pending.size) this.reviewJobs.delete(key);
      else if (!job.run.view.transcript.busy) this.startReview(job.run);
    });
  }

  async rewrite(sessionId: string, revision: string, position: number, edit: string | { index: number; comment: string }) {
    const run = this.active;
    if (!run || run.disposed || run.key !== sessionId || revision !== this.historyRevision) throw new Conflict('The conversation changed. Reopen it before editing.');
    if (this.changing || this.submitting.has(run) || run.restoring.size || run.preventQueueStart) throw new Conflict('Wait for the current conversation change before editing.');
    const stoppingTurn = run.activeTurnId;
    const transport = this.transportEpoch;
    const checkNoContinuation = () => {
      if (run.queued.length || run.awaitingQueuedTurn || run.view.goalUnavailable || run.view.goal?.status === 'active') throw new Conflict('Clear queued prompts and pause any active goal before editing.');
    };
    checkNoContinuation();
    if (!Number.isSafeInteger(position) || position < run.historyOrigin) throw new Error('Invalid message position.');
    const messages = visibleMessages(this.view.transcript.messages);
    const index = position - run.historyOrigin;
    const expected = messages[index];
    if (!expected) throw new Error('Message no longer exists.');
    if (expected.role !== 'user') throw new Error('Only your messages can be edited.');
    const replacement = typeof edit === 'string' ? edit : messageText(expected);
    let annotations = expected.annotations;
    if (typeof edit !== 'string') {
      const comment = typeof edit.comment === 'string' ? edit.comment.trim() : '';
      if (!Number.isSafeInteger(edit.index) || edit.index < 0 || !annotations?.[edit.index] || !comment || comment.length > 8000) {
        throw new Error('Invalid annotation edit.');
      }
      if (annotations[edit.index].comment === comment) throw new Error('The annotation has not changed.');
      annotations = annotations.map((note, index) => index === edit.index ? { ...note, comment } : note);
    } else if (!replacement.trim() || replacement.length > 1024 * 1024) throw new Error('Invalid message replacement.');
    const turnId = expected.entryId && run.itemTurns.get(expected.entryId);
    if (!turnId) throw new Conflict('This message is not saved yet. Reopen the conversation and try again.');
    // Native history can be cut only at a turn boundary. Do not remove an
    // earlier user message to edit a later steering message in the same turn.
    if (messages.slice(0, index).some(message => message.role === 'user' && message.entryId && run.itemTurns.get(message.entryId) === turnId)) {
      throw new Conflict('This message was sent while Codex was working. Edit the first message of that turn instead.');
    }
    const { cwd, key, modelId, provider, effort } = run;
    this.changing = true;
    this.holdingTranscript = true;
    this.sessions.beginReplacement();
    this.reviewInputChanged(run);
    let candidate: Run | undefined, candidateId: string | undefined, committed = false;
    try {
      const images: PromptImage[] = [];
      if (typeof expected.content !== 'string') {
        for (const block of expected.content) if (block.type === 'image') images.push(await this.restoreImage(block));
      }
      const source = await this.sessions.requireKnown(key);
      const checkSource = () => {
        if (this.transportEpoch !== transport || this.stopped || run.disposed || this.active !== run ||
            this.historyRevision !== revision) throw new Conflict('The conversation changed. Reopen it before editing.');
        checkNoContinuation();
        if ([...run.activeTurns].some(id => id !== stoppingTurn)) throw new Conflict('A different response started. Try saving the edit again.');
      };
      checkSource();
      if (stoppingTurn && run.activeTurns.has(stoppingTurn)) {
        // Interrupt only the turn the user saw when saving. An RPC reply is
        // not proof the turn ended; wait for the terminal lifecycle before forking.
        const interrupted = await this.interruptTurn(run, stoppingTurn, 5_000).then(() => true, () => false);
        if (!interrupted && run.activeTurns.has(stoppingTurn)) void this.reconcileLifecycle(run);
      }
      const deadline = Date.now() + 10_000;
      while (run.view.transcript.busy || run.activeTurns.size) {
        checkSource();
        if (Date.now() >= deadline) throw new Conflict('Codex did not confirm that the response stopped. Your edit is still here.');
        await delay(40);
      }
      checkSource();
      // Codex owns conversation history. Prepare a new native revision, then
      // swap it under the same Canvas key only after the prompt is accepted.
      const response = await this.codex.request<{ thread?: unknown }>('thread/fork', {
        threadId: run.thread.id, beforeTurnId: turnId, excludeTurns: true, cwd, developerInstructions: run.developerInstructions,
        ...(modelId ? { model: modelId, modelProvider: provider } : {}),
        ...(run.view.goal ? { deferGoalContinuation: true } : {}),
        config: { ...progressToolConfig, model_reasoning_effort: effort },
      });
      const fork = nativeThread(response.thread);
      if (fork.id === run.thread.id) throw new Error('Codex did not prepare a new conversation revision.');
      candidateId = fork.id;
      candidate = await this.makeRun(fork, cwd, run.developerInstructions, record(response) ?? {}, key);
      if ((modelId && candidate.modelId !== modelId) || candidate.effort !== effort) {
        await this.codex.request('thread/settings/update', { threadId: fork.id, ...(modelId ? { model: modelId } : {}), effort });
        if (modelId) candidate.modelId = modelId;
        candidate.effort = effort;
      }
      const name = run.name || source.name || source.firstMessage.split('\n').find(line => line.trim())?.slice(0, 100) || 'New chat';
      await this.codex.request('thread/name/set', { threadId: fork.id, name });
      candidate.name = name;
      this.refreshState(candidate, false);
      await this.submit(candidate, { type: 'prompt', message: replacement, capabilities: moveCapabilities(expected.capabilities, messageText(expected), replacement), ...(annotations?.length ? { annotations } : {}), ...(images.length ? { images } : {}) });
      const next = await this.sessions.metadata.update(metadata => ({
        ...metadata, lastSession: key,
        sessionVersions: { ...metadata.sessionVersions, [key]: [...this.sessions.versions(key, metadata), fork.id] },
      }));
      committed = true;
      if (this.reviewJobs.get(key)?.run !== candidate) this.cancelReviews(key);
      this.exitNotifications.cancel(run.thread.id);
      await this.retireActive();
      this.activate(candidate);
      this.publish('metadata', next);
      if (!candidate.view.transcript.busy) await this.complete(key, suppressGoalNotification(candidate.view.goal?.status), candidate.settledReplyPreview).catch(error => this.error(error));
      return { cwd: this.view.cwd, state: this.view.state };
    } finally {
      if (!committed && candidateId) {
        if (candidate && this.reviewJobs.get(key)?.run === candidate) this.cancelReviews(key);
        // A rejected edit leaves the source intact and doesn't expose the
        // abandoned candidate as a second chat.
        if (candidate) await this.disposeRun(candidate, true);
        const abandoned = candidateId;
        await this.codex.request('thread/archive', { threadId: abandoned }).catch(() => this.sessions.hideAbandoned(abandoned));
      }
      this.sessions.endReplacement();
      this.publish('sessions-changed', null);
      this.finishChange();
    }
  }

  async rename(path: string, name: string) {
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    name = name.trim();
    if (!name) throw new Error('Conversation name cannot be empty.');
    const item = await this.sessions.requireKnown(path);
    const { id, firstMessage } = item;
    await this.codex.request('thread/name/set', { threadId: id, name });
    if (!firstMessage && !this.sessions.metadata.get().namedEmptySessions?.includes(path)) {
      await this.sessions.metadata.update(value => ({ ...value, namedEmptySessions: [...(value.namedEmptySessions ?? []), path] }));
    }
    const run = this.runs.get(id);
    if (run) {
      run.name = name;
      this.dispatch(run, { type: 'session_info_changed', name: run.name });
      this.refreshState(run);
    }
    this.sessions.renameCached(item, name);
    this.publish('sessions-changed', null);
  }

  async archiveChat(path: string) {
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    this.changing = true;
    try {
      const { id } = await this.sessions.requireKnown(path);
      const run = this.runs.get(id);
      if (run && (run.view.transcript.busy || run.activeTurns.size || run.queued.length || this.submitting.has(run) || run.view.goalUnavailable || run.view.goal?.status === 'active')) {
        throw new Conflict('Finish the current work, clear queued prompts, and pause any active goal before archiving this chat.');
      }
      this.cancelReviews(path);
      // Archive is Canvas display metadata only. Never invoke native archive or delete.
      const next = await this.sessions.metadata.update(value => ({
        ...value,
        archivedSessions: [...(value.archivedSessions ?? []), path],
        lastSession: value.lastSession === path ? undefined : value.lastSession,
      }));
      if (run && run === this.active) {
        this.active = undefined;
        this.view = this.blank(run.cwd);
        this.historyRevision = randomUUID();
      }
      if (run) await this.disposeRun(run);
      this.sessions.forget(path);
      this.publish('metadata', next);
    } finally { this.finishChange(); }
  }

  async undoArchiveChat() {
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    this.changing = true;
    try {
      const next = await this.sessions.metadata.update(value => ({
        ...value,
        archivedSessions: (value.archivedSessions ?? []).slice(0, -1),
      }));
      this.publish('metadata', next);
      this.publish('sessions-changed', null);
    } finally { this.finishChange(); }
  }

  async deleteChat(path: string) {
    if (this.changing) throw new Conflict('Wait for the conversation change to finish.');
    this.changing = true;
    try {
      const { id } = await this.sessions.requireKnown(path);
      this.deleting = id;
      const run = this.runs.get(id);
      if (run && (run.view.transcript.busy || run.activeTurns.size || run.queued.length || this.submitting.has(run) || run.view.goalUnavailable || run.view.goal?.status === 'active')) {
        throw new Conflict('Stop the chat, clear queued prompts, and pause any active goal before deleting it.');
      }
      this.cancelReviews(path);
      // An edit forks the prior revision. Codex won't delete a thread while a
      // fork still references it, so delete this chat's revisions newest first.
      const versions = new Set(this.sessions.versions(path));
      for (const version of [...versions].reverse()) {
        try { await this.codex.request('thread/delete', { threadId: version }); }
        catch (error) {
          if (version === id || !(error instanceof Error) || !/unknown|not found|no rollout|does not exist/i.test(error.message)) throw error;
        }
      }
      if (run) {
        if (run === this.active) {
          this.active = undefined;
          this.view = this.blank(run.cwd);
          this.historyRevision = randomUUID();
        }
        await this.disposeRun(run);
      }
      await this.sessions.metadata.update(value => ({
        ...value, lastSession: value.lastSession === path ? undefined : value.lastSession,
        sessionReviews: Object.fromEntries(Object.entries(value.sessionReviews ?? {}).filter(([key]) => key !== path)),
        outputGuideSessions: (value.outputGuideSessions ?? []).filter(thread => !versions.has(thread)),
        folderPromptSessions: (value.folderPromptSessions ?? []).filter(thread => !versions.has(thread)),
        namedEmptySessions: (value.namedEmptySessions ?? []).filter(entry => entry !== path),
        ...(value.sessionOrder ? { sessionOrder: value.sessionOrder.filter(entry => entry !== path) } : {}),
      })).catch(() => { /* Native deletion has already succeeded. */ });
      if (this.updateSleeps.has(id)) await this.forgetUpdateSleep(id).catch(error => this.error(error));
      await this.promptStore.remove(path).catch(() => {});
      await this.outputs.remove(path).catch(error => this.error(error));
      this.nextTurnSettings.delete(path);
      this.sessions.forget(path);
      this.publish('sessions-changed', null);
    } finally {
      this.deleting = undefined;
      this.finishChange();
    }
  }

  private notification(notification: CodexNotification) {
    // Includes native threads that don't currently have a visible Canvas run.
    if (/^(turn\/|item\/|error$|thread\/(started|closed|deleted|compacted|status\/changed|queue\/changed|goal\/(updated|cleared))$)/.test(notification.method)) this.nativeActivityRevision++;
    const threadId = text(notification.params.threadId);
    if (!threadId || this.textWorker.owns(threadId)) return;
    if (/^(turn\/|item\/|thread\/(deleted|compacted|settings\/updated))/.test(notification.method)) {
      const invalidated = new Set<string>();
      for (const cache of [this.preloads, this.previousPreviews]) {
        for (const [path, entry] of cache) if (entry.item.id === threadId) {
          cache.delete(path);
          invalidated.add(path);
        }
      }
      for (const [path, id] of this.previewOwners) if (id === threadId) {
        this.previewOwners.delete(path);
        invalidated.add(path);
      }
      if (invalidated.size) this.publish('session-previews-invalidated', [...invalidated]);
    }
    if (this.openingNative?.id === threadId && /^(turn\/|item\/|thread\/(deleted|compacted))/.test(notification.method)) this.openingNative.previewInvalidated = true;
    const run = this.runs.get(threadId);
    if (!run) {
      if (this.openingNative?.id === threadId) this.openingNative.notifications.push(notification);
      else if (notification.method.startsWith('thread/')) this.publish('sessions-changed', null);
      return;
    }
    if (run.hydrating) { run.deferred.push(notification); return; }
    if (run.submittingPromptEvents) { run.submittingPromptEvents.push(notification); return; }
    this.handleNotification(run, notification);
  }
  private handleNotification(run: Run, notification: CodexNotification) {
    const params = notification.params;
    if (notification.method.startsWith('item/') && run.view.transcript.activity.startsWith('Retrying') &&
        run.activeTurns.has(text(params.turnId) ?? '')) this.dispatch(run, { type: 'auto_retry_end' });
    switch (notification.method) {
      case 'thread/goal/updated': if (record(params.goal)) this.applyGoal(run, params.goal as ThreadGoal); break;
      case 'thread/goal/cleared': this.applyGoal(run, null); break;
      case 'thread/name/updated': {
        const name = text(params.threadName) ?? '';
        run.name = name || undefined;
        this.dispatch(run, { type: 'session_info_changed', name });
        this.refreshState(run);
        break;
      }
      case 'thread/settings/updated': {
        const settings = record(params.threadSettings);
        run.modelId = text(settings?.model) ?? run.modelId;
        run.provider = text(settings?.modelProvider) ?? run.provider;
        run.effort = asThinking(settings?.effort, run.effort);
        this.refreshState(run);
        break;
      }
      case 'thread/queue/changed': void this.refreshQueue(run).catch(error => this.error(error)); break;
      case 'thread/status/changed':
        run.lifecycleRevision++;
        if (isInactiveThreadStatus(record(params.status)?.type)) { this.checkExit(run); void this.reconcileLifecycle(run); }
        break;
      case 'error': {
        // The native error notification is distinct from turn/completed.
        // Preserve a non-retrying error for a later confirmed terminal state.
        const turnId = text(params.turnId), error = record(params.error);
        if (!turnId || !run.activeTurns.has(turnId) || !error) break;
        if (params.willRetry === true) {
          const counts = text(error.message)?.match(/\b(\d+)\s*\/\s*(\d+)\b/);
          this.dispatch(run, { type: 'auto_retry_start', ...(counts ? { attempt: Number(counts[1]), maxAttempts: Number(counts[2]) } : {}) });
        } else if (params.willRetry === false) {
          if (run.view.transcript.activity.startsWith('Retrying')) this.dispatch(run, { type: 'auto_retry_end' });
          run.terminalErrors.set(turnId, error);
          if (run === this.active) this.error(text(error.message) ?? 'Codex reported a generation error.');
          void this.reconcileLifecycle(run);
        }
        break;
      }
      case 'thread/closed':
        void this.reconcileLifecycle(run);
        break;
      case 'thread/compacted':
        // thread/compacted reports completion, not the beginning of work.
        if (run.view.transcript.activity === 'Compacting context') this.dispatch(run, { type: 'compaction_end' });
        break;
      case 'turn/started': {
        run.lifecycleRevision++;
        run.hasStarted = true;
        const turn = nativeTurn(params.turn);
        if (turn) this.startTurn(run, turn);
        // A native follow-up can cross the stop boundary just as Codex starts
        // it. Interrupt that newly reported turn too; otherwise a stop could
        // leave one last follow-up running after its queue entry disappeared.
        if (turn && run.preventQueueStart) void this.interruptTurn(run, turn.id).catch(() => { /* It may already have completed. */ });
        break;
      }
      case 'turn/plan/updated': this.progressUpdated(run, params); break;
      case 'item/started': this.itemStarted(run, params); break;
      case 'item/completed': {
        const item = nativeItem(params.item), turnId = this.turnId(params);
        if (item?.type === 'commandExecution' && turnId && !run.preventQueueStart) {
          if (run.activeTurns.has(turnId) && typeof item.processId === 'string') this.exitNotifications.begin(run.thread.id);
          this.exitNotifications.completed(run.thread.id, turnId, item);
          this.checkExit(run);
        }
        // Record only a new native completion event, never hydrated history.
        if (item?.type === 'agentMessage' && !run.completedItems.has(item.id)) {
          try {
            const phase = text(item.phase) ?? run.replyPhases?.get(item.id);
            const outputs = extractOutputs(item.id, text(item.text) ?? '', phase);
            void this.outputs.add(run.key, outputs).then(changed => {
              if (changed) this.publish('outputs-changed', run.key);
            }).catch(error => this.error(error));
          } catch (error) { this.error(error); }
        }
        this.itemCompleted(run, params);
        if (item?.type === 'commandExecution' && this.exitNotifications.has(run.thread.id)) this.publishWakes();
        break;
      }
      case 'item/agentMessage/delta': this.agentDelta(run, params); break;
      case 'item/reasoning/textDelta': break; // Content is not a summary or title.
      case 'item/reasoning/summaryTextDelta': this.reasoningDelta(run, params, true); break;
      case 'item/plan/delta': this.reasoningDelta(run, params); break;
      case 'item/commandExecution/outputDelta':
      case 'item/fileChange/outputDelta':
      case 'item/mcpToolCall/progress': this.toolDelta(run, params); break;
      case 'item/fileChange/patchUpdated': this.fileChangePatch(run, params); break;
      case 'turn/completed': this.turnCompleted(run, params); break;
      case 'thread/deleted':
        this.exitNotifications.cancel(run.thread.id);
        this.publishWakes();
        if (run === this.active && this.deleting !== run.thread.id) this.error('This Codex conversation was deleted.');
        break;
    }
  }
  private turnId(params: Native) { return text(params.turnId) ?? nativeTurn(params.turn)?.id; }
  private sealAssistant(run: Run, turnId: string) {
    const previous = run.assistants.get(turnId)?.at(-1);
    if (previous) previous.sealed = true;
  }
  private assistant(run: Run, turnId: string, timestamp = Date.now(), itemId?: string, history?: Message[]): LocalAssistant {
    const known = itemId ? run.assistantItems.get(itemId) : undefined;
    if (known) return known;
    const segments = run.assistants.get(turnId) ?? [];
    let segment = segments.at(-1);
    if (!segment || segment.sealed) {
      const message: Assistant = { role: 'assistant', content: [], entryId: `assistant:${turnId}:${segments.length}`, timestamp, stopReason: 'pending' };
      segment = { message, blocks: new Map(), textBlocks: new Map(), thinkingBlocks: new Map(), reasoning: new Map() };
      segments.push(segment);
      run.assistants.set(turnId, segments);
      if (history) history.push(message);
      else this.dispatch(run, { type: 'message_start', message });
    }
    if (itemId) run.assistantItems.set(itemId, segment);
    return segment;
  }
  private updateAssistant(run: Run, assistant: LocalAssistant, assistantMessageEvent: AssistantMessageEvent) {
    this.dispatch(run, { type: 'message_update', assistantId: assistant.message.entryId, assistantMessageEvent });
  }
  private finishAssistants(run: Run, turn: NativeTurn, history?: Message[]) {
    const stopReason = statusStop(turn.status);
    const workEndedAtMs = !isTerminalStatus(turn.status) ? undefined : turnTime(turn.completedAt) ?? (history ? undefined : Date.now());
    const last = run.assistants.get(turn.id)?.at(-1);
    // A failed turn may have no assistant item after its latest user message.
    if ((stopReason === 'error' || stopReason === 'aborted') && (!last || last.sealed)) {
      const endedAt = number(turn.completedAt) ?? number(turn.startedAt);
      this.assistant(run, turn.id, endedAt === undefined ? Date.now() : endedAt * 1000, undefined, history);
    }
    const segments = run.assistants.get(turn.id) ?? [];
    for (const [index, assistant] of segments.entries()) {
      // Earlier segments can still receive their own late item updates while
      // the turn is active. Only the final segment owns the terminal status.
      assistant.message.stopReason = index === segments.length - 1 ? stopReason : stopReason === 'pending' ? 'pending' : 'stop';
      if (index === segments.length - 1) assistant.message.workEndedAtMs = workEndedAtMs;
      if (assistant.message.stopReason === 'error' || assistant.message.stopReason === 'aborted') assistant.message.errorMessage = this.turnError(turn);
      if (!history) this.dispatch(run, { type: 'message_end', message: assistant.message });
    }
  }
  private itemStarted(run: Run, params: Native) {
    const item = nativeItem(params.item), turnId = this.turnId(params);
    if (!item || !turnId) return;
    const startedAtMs = number(params.startedAtMs) ?? number(item.startedAtMs);
    if (item.type === 'sleep' && !run.seenItems.has(item.id) && run.activeTurns.has(turnId)) {
      const duration = number(item.durationMs), start = startedAtMs ?? Date.now();
      if (duration !== undefined && duration > 0 && Number.isSafeInteger(start + duration)) {
        const sleeps = this.nativeSleeps.get(run) ?? new Map<string, number>();
        sleeps.set(item.id, start + duration);
        this.nativeSleeps.set(run, sleeps);
      }
    }
    run.itemTurns.set(item.id, turnId); run.itemTimes.set(item.id, startedAtMs ?? itemTime(item));
    if (run.seenItems.has(item.id)) return;
    run.seenItems.add(item.id);
    if (item.type === 'userMessage') {
      if (isExitCallback(item.clientId, item.content)) { this.sealAssistant(run, turnId); return; }
      const clientId = text(item.clientId), local = clientId ? run.localUsers.get(clientId) : undefined;
      if (local) {
        const message = { ...local.message, entryId: item.id };
        if (local.displayed) this.dispatch(run, { type: 'message_end', message });
        else { this.sealAssistant(run, turnId); local.displayed = true; this.dispatch(run, { type: 'message_start', message }); this.dispatch(run, { type: 'message_end', message }); }
      } else {
        const inputs = array(item.content), display = this.displayInputs(inputs);
        const message = this.projectUser(display, run.itemTimes.get(item.id) ?? Date.now(), item.id, inputs);
        this.sealAssistant(run, turnId);
        this.dispatch(run, { type: 'message_start', message }); this.dispatch(run, { type: 'message_end', message });
      }
      return;
    }
    if (item.type === 'contextCompaction') { this.dispatch(run, { type: 'compaction_start', startedAtMs: run.itemTimes.get(item.id) }); return; }
    if (item.type === 'reasoning' || item.type === 'plan' || item.type === 'hookPrompt') {
      const assistant = this.assistant(run, turnId, run.itemTimes.get(item.id), item.id);
      if (assistant.thinkingBlocks.has(item.id)) return;
      const index = assistant.message.content.length;
      assistant.thinkingBlocks.set(item.id, index);
      if (item.type === 'reasoning') assistant.reasoning.set(item.id, reasoningStream(item));
      const supplied = thinkingText(item);
      const startedAtMs = run.itemTimes.get(item.id);
      const summaryParts = item.type === 'reasoning' ? orderedSummaries(reasoningStream(item)) : undefined;
      assistant.message.content.push({ type: 'thinking', thinking: supplied, source: item.type, startedAtMs, ...(summaryParts ? { summaryParts } : {}) });
      this.updateAssistant(run, assistant, { type: 'thinking_start', contentIndex: index, startedAtMs, source: item.type, ...(summaryParts ? { summaryParts } : {}) });
      if (supplied.trim()) this.updateAssistant(run, assistant, { type: 'thinking_delta', contentIndex: index, delta: supplied });
      return;
    }
    if (item.type === 'agentMessage') {
      const phase = text(item.phase);
      if (phase) (run.replyPhases ??= new Map()).set(item.id, phase);
      const assistant = this.assistant(run, turnId, run.itemTimes.get(item.id), item.id);
      if (assistant.textBlocks.has(item.id)) return;
      const index = assistant.message.content.length;
      assistant.textBlocks.set(item.id, index);
      const startedAtMs = run.itemTimes.get(item.id);
      assistant.message.content.push({ type: 'text', text: '', startedAtMs, itemId: item.id, ...(phase ? { phase } : {}) });
      this.updateAssistant(run, assistant, { type: 'text_start', contentIndex: index, startedAtMs, itemId: item.id, ...(phase ? { phase } : {}) });
      return;
    }
    const tool = this.toolShape(item);
    if (!tool) return;
    const assistant = this.assistant(run, turnId, run.itemTimes.get(item.id), item.id);
    const index = assistant.message.content.length;
    const call: ToolCallBlock = { type: 'toolCall', id: item.id, name: tool.name, arguments: tool.args };
    assistant.blocks.set(item.id, index); assistant.message.content.push(call);
    run.toolsByItem.set(item.id, { name: tool.name, args: tool.args, turnId });
    this.updateAssistant(run, assistant, { type: 'toolcall_start', contentIndex: index, id: item.id, toolName: tool.name });
    this.updateAssistant(run, assistant, { type: 'toolcall_end', contentIndex: index, toolCall: call });
    this.dispatch(run, { type: 'tool_execution_start', toolCallId: item.id, toolName: tool.name, args: tool.args, ...(tool.group ? { group: tool.group } : {}), startedAtMs: run.itemTimes.get(item.id) });
  }
  private itemCompleted(run: Run, params: Native) {
    const item = nativeItem(params.item), turnId = this.turnId(params);
    if (!item || !turnId) return;
    run.itemTurns.set(item.id, turnId);
    if (!run.seenItems.has(item.id) && item.type !== 'contextCompaction') this.itemStarted(run, { ...params, item });
    run.completedItems.add(item.id);
    this.nativeSleeps.get(run)?.delete(item.id);
    if (item.type === 'contextCompaction') {
      this.dispatch(run, { type: 'compaction_end' });
      if (!run.activeTurns.size) void this.reconcileLifecycle(run);
      return;
    }
    if (item.type === 'reasoning' || item.type === 'plan' || item.type === 'hookPrompt') {
      const assistant = this.assistant(run, turnId, run.itemTimes.get(item.id), item.id);
      const index = assistant.thinkingBlocks.get(item.id) ?? 0;
      const previous = assistant.message.content[index];
      // Some native backends stream the summary but omit it from item/completed.
      const streamed = assistant.reasoning.get(item.id);
      const finished = thinkingText(item, streamed);
      const nativeParts = item.type === 'reasoning' ? orderedSummaries(reasoningStream(item)) : undefined;
      const summaryParts = nativeParts?.length ? nativeParts : streamed ? orderedSummaries(streamed) : previous?.type === 'thinking' ? previous.summaryParts : undefined;
      assistant.reasoning.delete(item.id);
      const content = finished.trim() ? finished : previous?.type === 'thinking' ? previous.thinking : '';
      const completedAtMs = number(params.completedAtMs) ?? number(item.completedAtMs) ?? Date.now();
      assistant.message.content[index] = { ...(previous?.type === 'thinking' ? previous : {}), type: 'thinking', thinking: content, completedAtMs, ...(summaryParts ? { summaryParts } : {}) };
      this.updateAssistant(run, assistant, { type: 'thinking_end', contentIndex: index, content, completedAtMs, ...(summaryParts ? { summaryParts } : {}) });
      return;
    }
    if (item.type === 'agentMessage') {
      const phase = text(item.phase) ?? run.replyPhases?.get(item.id);
      if (phase) (run.replyPhases ??= new Map()).set(item.id, phase);
      const assistant = this.assistant(run, turnId, run.itemTimes.get(item.id), item.id);
      const index = assistant.textBlocks.get(item.id) ?? 0;
      const content = text(item.text) ?? '';
      assistant.message.content[index] = { type: 'text', text: content, itemId: item.id, startedAtMs: run.itemTimes.get(item.id), ...(phase ? { phase } : {}) };
      this.updateAssistant(run, assistant, { type: 'text_end', contentIndex: index, content, itemId: item.id, ...(phase ? { phase } : {}) });
      return;
    }
    const tool = this.toolShape(item);
    if (!tool) return;
    const remembered = run.toolsByItem.get(item.id) ?? { name: tool.name, args: tool.args, turnId };
    const completedAtMs = number(params.completedAtMs) ?? number(item.completedAtMs) ?? Date.now();
    this.dispatch(run, {
      type: 'tool_execution_end', toolCallId: item.id, toolName: remembered.name, args: remembered.args,
      result: { content: [{ type: 'text', text: tool.output }], details: tool.details }, isError: tool.isError, durationMs: tool.durationMs,
      completedAtMs,
    });
    this.progressCheckpoint(run, turnId);
  }
  private agentDelta(run: Run, params: Native) {
    const turnId = this.turnId(params), itemId = text(params.itemId), delta = text(params.delta);
    if (!turnId || !itemId || delta === undefined) return;
    const assistant = this.assistant(run, turnId, undefined, itemId);
    let index = assistant.textBlocks.get(itemId);
    if (index === undefined) {
      index = assistant.message.content.length;
      assistant.textBlocks.set(itemId, index);
      const startedAtMs = run.itemTimes.get(itemId) ?? Date.now();
      assistant.message.content.push({ type: 'text', text: '', startedAtMs, itemId });
      this.updateAssistant(run, assistant, { type: 'text_start', contentIndex: index, startedAtMs, itemId });
    }
    const old = assistant.message.content[index];
    assistant.message.content[index] = { ...(old?.type === 'text' ? old : {}), type: 'text', text: (old?.type === 'text' ? old.text : '') + delta };
    this.updateAssistant(run, assistant, { type: 'text_delta', contentIndex: index, delta });
  }
  private reasoningDelta(run: Run, params: Native, summary = false) {
    const turnId = this.turnId(params), itemId = text(params.itemId), delta = text(params.delta);
    if (!turnId || !itemId || delta === undefined) return;
    const assistant = this.assistant(run, turnId, undefined, itemId);
    let index = assistant.thinkingBlocks.get(itemId);
    if (index === undefined) {
      const startedAtMs = run.itemTimes.get(itemId) ?? Date.now();
      const source = summary ? 'reasoning' : 'plan';
      index = assistant.message.content.length; assistant.thinkingBlocks.set(itemId, index);
      assistant.message.content.push({ type: 'thinking', thinking: '', source, startedAtMs });
      this.updateAssistant(run, assistant, { type: 'thinking_start', contentIndex: index, startedAtMs, source });
    }
    const old = assistant.message.content[index];
    const previous = old?.type === 'thinking' ? old.thinking : '';
    let next = previous + delta;
    if (summary) {
      let streamed = assistant.reasoning.get(itemId);
      if (!streamed) { streamed = reasoningStream(); assistant.reasoning.set(itemId, streamed); }
      const part = number(params.summaryIndex) ?? 0;
      streamed.set(part, (streamed.get(part) ?? '') + delta);
      const summaryParts = orderedSummaries(streamed);
      next = summaryParts.join('\n\n');
      if (previous === next && old?.type === 'thinking' && JSON.stringify(old.summaryParts) === JSON.stringify(summaryParts)) return;
      assistant.message.content[index] = { ...(old?.type === 'thinking' ? old : {}), type: 'thinking', thinking: next, summaryParts };
      this.updateAssistant(run, assistant, { type: 'thinking_replace', contentIndex: index, content: next, summaryParts });
      return;
    }
    if (previous === next) return;
    assistant.message.content[index] = { ...(old?.type === 'thinking' ? old : {}), type: 'thinking', thinking: next };
    this.updateAssistant(run, assistant, next.startsWith(previous)
      ? { type: 'thinking_delta', contentIndex: index, delta: next.slice(previous.length) }
      : { type: 'thinking_replace', contentIndex: index, content: next });
  }

  private toolDelta(run: Run, params: Native) {
    const itemId = text(params.itemId), delta = text(params.delta) ?? text(params.message);
    if (!itemId || delta === undefined) return;
    const tool = run.toolsByItem.get(itemId);
    if (!tool) return;
    const current = run.view.transcript.tools[itemId]?.result?.content.filter((block): block is TextBlock => block.type === 'text').map(block => block.text).join('') ?? '';
    this.dispatch(run, { type: 'tool_execution_update', toolCallId: itemId, toolName: tool.name, args: tool.args, partialResult: { content: [{ type: 'text', text: current + delta }] } });
  }
  private fileChangePatch(run: Run, params: Native) {
    const itemId = text(params.itemId);
    if (!itemId) return;
    const tool = run.toolsByItem.get(itemId);
    if (!tool) return;
    const changes = array(params.changes);
    this.dispatch(run, {
      type: 'tool_execution_update', toolCallId: itemId, toolName: tool.name, args: { changes },
      partialResult: { content: [{ type: 'text', text: safeJson(changes) }], details: { changes } },
    });
  }
  private startTurn(run: Run, turn: NativeTurn) {
    if (run.finishedTurns.has(turn.id) || run.activeTurns.has(turn.id)) return;
    // A delayed start notification for an already-admitted turn must not
    // consume the wait for its queued successor.
    this.clearQueuedTurnWait(run);
    run.awaitingQueuedTurn = false;
    run.lifecycleRevision++;
    run.activeTurnId = turn.id;
    run.activeTurns.add(turn.id);
    this.trackProgressTurn(run, turn);
    this.dispatch(run, { type: 'agent_start', startedAtMs: turnTime(turn.startedAt) ?? Date.now() });
  }

  // ThreadStatus describes the whole thread, not the specific generation.
  // Poll the actual turn IDs even when ThreadStatus still claims active.
  // Use the paginated API: full thread/read hydration is deprecated and may
  // fail for paginated conversations. Never interrupt to repair this UI.
  private async reconcileBeforeAdmission(run: Run) {
    const revision = run.lifecycleRevision;
    let turns: NativeTurn[];
    try { turns = await this.lifecycleTurns(run); }
    catch { return; } // No unverified retry or inferred interruption.
    if (run.disposed || revision !== run.lifecycleRevision) return;
    const latest = turns[0];
    let nativeIdle = false;
    if (turns.some(turn => (run.activeTurns.has(turn.id) || turn === latest) && unrecordedInterruption(turn))) {
      try {
        const result = await boundedCodexRequest<{ thread?: unknown }>(this.codex, 'thread/read',
          { threadId: run.thread.id, includeTurns: false }, 4_000);
        const native = record(result.thread);
        nativeIdle = native?.id === run.thread.id && isInactiveThreadStatus(record(native.status)?.type);
      } catch { /* A failed status read cannot prove a turn ended. */ }
      if (run.disposed || revision !== run.lifecycleRevision) return;
    }
    if (latest && isActiveStatus(latest.status) && !run.activeTurns.has(latest.id)) this.startTurn(run, latest);
    const recoveryRevision = run.lifecycleRevision;
    const terminal = [...run.activeTurns].flatMap(id => {
      const turn = turns.find(value => value.id === id);
      return turn && confirmedHistoryTerminal(turn, nativeIdle) ? [turn] : [];
    });
    const ended = await Promise.all(terminal.map(turn => this.terminalItems(run, turn).catch(() => turn)));
    // A turn that completed while loading its items is already reconciled.
    // Never replay the user prompt; only correct the admission decision.
    if (run.disposed || recoveryRevision !== run.lifecycleRevision) return;
    for (const turn of ended) await this.recoverTerminalTurn(run, turn);
    if (!run.activeTurns.size && run.view.transcript.busy && latest && confirmedHistoryTerminal(latest, nativeIdle)) {
      await this.continueOrSettle(run, latest.status === 'interrupted');
    }
  }

  private async lifecycleTurns(run: Run): Promise<NativeTurn[]> {
    try {
      const result = await boundedCodexRequest<{ data?: unknown[] }>(this.codex, 'thread/turns/list',
        { threadId: run.thread.id, limit: 20, sortDirection: 'desc', itemsView: 'notLoaded' }, 4_000);
      if (!Array.isArray(result.data)) throw new Error('Invalid native turn page.');
      return result.data.map(value => nativeTurn(record(value)?.turn ?? value)).filter((turn): turn is NativeTurn => !!turn);
    } catch (error) {
      if (!unavailablePagination(error)) throw error;
      // Compatibility with Codex builds predating paginated history.
      const result = await boundedCodexRequest<{ thread?: unknown }>(this.codex, 'thread/read',
        { threadId: run.thread.id, includeTurns: true }, 4_000);
      const thread = record(result.thread);
      if (thread?.id !== run.thread.id || !Array.isArray(thread.turns)) throw new Error('Invalid native turn history.');
      return thread.turns.map(nativeTurn).filter((turn): turn is NativeTurn => !!turn).reverse();
    }
  }

  private async terminalItems(run: Run, turn: NativeTurn): Promise<NativeTurn> {
    if (turn.itemsView !== 'notLoaded' && turn.itemsView !== 'summary' && Array.isArray(turn.items)) return turn;
    const deadline = Date.now() + 4_000;
    try {
      const items: NativeItem[] = [];
      let cursor: string | undefined;
      const cursors = new Set<string>();
      do {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw new Error('Final item recovery timed out.');
        const page = await boundedCodexRequest<{ data?: unknown[]; nextCursor?: unknown }>(this.codex, 'thread/items/list',
          { threadId: run.thread.id, turnId: turn.id, limit: 100, sortDirection: 'asc', ...(cursor ? { cursor } : {}) }, remaining);
        if (!Array.isArray(page.data)) throw new Error('Invalid native item page.');
        for (const raw of page.data) {
          const entry = record(raw);
          const item = nativeItem(entry?.item);
          if (!entry || !item || entry.turnId !== turn.id) continue;
          items.push({ ...item, startedAtMs: entry.startedAtMs ?? item.startedAtMs, completedAtMs: entry.completedAtMs ?? item.completedAtMs });
        }
        cursor = text(page.nextCursor) || undefined;
        if (cursor && cursors.has(cursor)) throw new Error('Repeated native item cursor.');
        if (cursor) cursors.add(cursor);
      } while (cursor && !run.disposed && !run.finishedTurns.has(turn.id));
      return { ...turn, items, itemsView: 'full' };
    } catch (error) {
      // Older paginated servers expose full turns but not item paging.
      if (unavailablePagination(error)) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) throw error;
        const page = await boundedCodexRequest<{ data?: unknown[] }>(this.codex, 'thread/turns/list',
          { threadId: run.thread.id, limit: 20, sortDirection: 'desc', itemsView: 'full' }, remaining);
        const full = array(page.data).map(value => nativeTurn(record(value)?.turn ?? value)).find(value => value?.id === turn.id);
        if (full && isTerminalStatus(full.status)) return full;
      }
      throw error;
    }
  }

  private async reconcileLifecycle(run: Run) {
    if (run.disposed || run.hydrating || !run.view.transcript.busy || this.submitting.has(run) ||
        this.lifecycleChecks.has(run) || run.queueWaitTimer) return;
    this.lifecycleChecks.add(run);
    const revision = run.lifecycleRevision;
    const current = () => !run.disposed && run.view.transcript.busy && !this.submitting.has(run) &&
      revision === run.lifecycleRevision;
    try {
      const [statusResult, turnResult] = await Promise.allSettled([
        boundedCodexRequest<{ thread?: unknown }>(this.codex, 'thread/read',
          { threadId: run.thread.id, includeTurns: false }, 4_000),
        this.lifecycleTurns(run),
      ]);
      if (!current()) return;
      const native = statusResult.status === 'fulfilled' ? record(statusResult.value.thread) : undefined;
      const status = native?.id === run.thread.id ? record(native.status)?.type : undefined;
      const turns = turnResult.status === 'fulfilled' ? turnResult.value : [];
      const priorIdle = run.idleObservation;
      const persistentIdle = isInactiveThreadStatus(status) && priorIdle?.revision === revision && Date.now() - priorIdle.at >= 1000;
      run.idleObservation = isInactiveThreadStatus(status) ? priorIdle?.revision === revision ? priorIdle : { revision, at: Date.now() } : undefined;

      // Resolve a missed turn/started if an already-busy run has no turn ID.
      if (!run.activeTurns.size) {
        const active = turns[0];
        if (active && isActiveStatus(active.status) && !isInactiveThreadStatus(status)) { this.startTurn(run, active); return; }
        if (isInactiveThreadStatus(status)) void this.continueOrSettle(run, run.preventQueueStart);
        return;
      }

      // Preserve the exact terminal status even if loading its items fails.
      // A failure to load details must never keep a finished turn Working.
      const terminal: NativeTurn[] = [];
      for (const id of run.activeTurns) {
        const turn = turns.find(candidate => candidate.id === id);
        if (turn && confirmedHistoryTerminal(turn, persistentIdle === true)) {
          try { terminal.push(await this.terminalItems(run, turn)); }
          catch {
            terminal.push(turn);
            if (current()) this.error('Codex ended the turn, but some final items could not be loaded. Reopen the chat to recover them.');
          }
          if (!current()) return;
        } else if (persistentIdle) {
          terminal.push({ id, status: 'failed', error: run.terminalErrors.get(id) ?? {
            message: 'Codex is no longer active; the final turn status was unavailable.',
          } });
        }
      }
      if (!current()) return;
      const latest = turns[0];
      if (terminal.length && latest && isActiveStatus(latest.status) && !isInactiveThreadStatus(status) && !run.activeTurns.has(latest.id)) this.startTurn(run, latest);
      for (const turn of terminal) this.recoverTerminalTurn(run, turn);
    } catch (error) { this.error(error); }
    finally { this.lifecycleChecks.delete(run); }
  }

  private recoverTerminalTurn(run: Run, turn: NativeTurn) {
    if (run.disposed || run.finishedTurns.has(turn.id)) return;
    for (const raw of array(turn.items)) {
      const item = nativeItem(raw);
      if (item && !run.completedItems.has(item.id)) this.itemCompleted(run, { turnId: turn.id, item });
    }
    return this.turnCompleted(run, { turn });
  }

  private trackProgressTurn(run: Run, turn: NativeTurn) {
    if (run.progressTurn?.id === turn.id) return;
    const now = Date.now();
    run.progressTurn = { id: turn.id, started: turnTime(turn.startedAt) ?? now };
  }

  private progressCheckpoint(run: Run, turnId: string) {
    const turn = run.progressTurn;
    if (!turn || turn.id !== turnId || turn.requested || turn.block || run.preventQueueStart ||
        !run.activeTurns.has(turn.id) || Date.now() - turn.started < progressDelayMs) return;
    const plan = turn.observation?.steps;
    if (plan?.some(step => step.status !== 'completed')) {
      this.progressUpdated(run, { turnId, plan });
      return;
    }
    turn.requested = true;
    // Skip tool/turn completion pairs delivered together. Never start, steer,
    // or enqueue a separate turn; an unsupported injection is harmless.
    queueMicrotask(() => {
      if (run.disposed || run.preventQueueStart || run.progressTurn !== turn || turn.block ||
          run.activeTurnId !== turnId || !run.activeTurns.has(turnId)) return;
      try {
        void this.codex.request('thread/inject_items', { threadId: run.thread.id, items: [{
          type: 'message', role: 'developer', content: [{ type: 'input_text', text: promptBody('progress-checkpoint') }],
        }] }).catch(() => {});
      } catch { /* Missing optional checkpoint guidance must not interrupt a turn. */ }
    });
  }

  private progressUpdated(run: Run, params: Native) {
    const turn = run.progressTurn;
    if (!turn || turn.id !== params.turnId || !run.activeTurns.has(turn.id)) return;
    const steps = parseProgress(params.plan);
    if (!steps) return;
    const now = Date.now();
    turn.observation = observeProgressCompletions(turn.observation, steps, now, turn.started);
    turn.stepIntervals = observeProgressStep(turn.stepIntervals ?? [], steps, now);
    if (now - turn.started < progressDelayMs ||
        (!turn.block && !steps.some(step => step.status !== 'completed'))) return;
    if (!turn.block) {
      const assistant = this.assistant(run, turn.id);
      turn.block = { assistant, index: assistant.message.content.length };
    }
    const { assistant, index } = turn.block;
    const previous = assistant.message.content[index];
    const progress = { type: 'progress' as const, steps, plan: progressPlan(steps, turn.observation.batches), stepIntervals: turn.stepIntervals, completionBatches: turn.observation.batches,
      startedAtMs: previous?.type === 'progress' ? previous.startedAtMs : now };
    assistant.message.content[index] = progress;
    this.updateAssistant(run, assistant, { type: 'progress', contentIndex: index, progress });
  }

  private turnCompleted(run: Run, params: Native) {
    const turn = nativeTurn(params.turn);
    if (!turn || !isTerminalStatus(turn.status) || run.finishedTurns.has(turn.id)) return;
    if (!turn.error && run.terminalErrors.has(turn.id)) turn.error = run.terminalErrors.get(turn.id);
    run.terminalErrors.delete(turn.id);
    run.finishedTurns.add(turn.id);
    const requested = this.requestedInterrupts.get(run);
    if ((turn.status === 'interrupted' || turn.status === 'failed') && !requested?.has(turn.id) &&
        (run.activeTurnId === turn.id || run.activeTurns.has(turn.id) && run.activeTurns.size === 1)) run.nativeDetached = true;
    requested?.delete(turn.id);
    run.lifecycleRevision++;
    run.activeTurns.delete(turn.id);
    if (run.progressTurn?.id === turn.id) {
      const block = run.progressTurn.block;
      const progress = block?.assistant.message.content[block.index];
      if (progress?.type === 'progress') {
        const now = Date.now();
        progress.completedAtMs = now;
        progress.stepIntervals = observeProgressStep(progress.stepIntervals ?? [], [], now);
      }
      run.progressTurn = undefined;
    }
    if (run.activeTurnId === turn.id) run.activeTurnId = undefined;
    this.finishAssistants(run, turn);
    run.settledReplyPreview = undefined;
    if (turn.status === 'completed') {
      const nativeReplies = new Map(array(turn.items).map(nativeItem).flatMap(item =>
        item?.type === 'agentMessage' ? [[item.id, item] as const] : []));
      // Use authoritative final messages when available; older servers did
      // not mark phases, so only use unmarked text in that legacy shape.
      const replies = [...nativeReplies.values()].map(item => ({ text: text(item.text) ?? '', phase: text(item.phase) ?? run.replyPhases?.get(item.id) }));
      for (const segment of run.assistants.get(turn.id) ?? []) {
        for (const block of segment.message.content) {
          if (block.type === 'text' && block.itemId && !nativeReplies.has(block.itemId) && run.completedItems.has(block.itemId)) {
            replies.push({ text: block.text, phase: run.replyPhases?.get(block.itemId) });
          }
        }
      }
      const hasPhases = replies.some(reply => reply.phase);
      const reply = replies.findLast(({ text, phase }) => text.trim() &&
        (hasPhases ? phase === 'final_answer' || phase === 'finalAnswer' : !phase));
      if (reply) run.settledReplyPreview = notificationPreview(reply.text);
    }
    this.collectReview(run, turn);
    if (!run.activeTurns.size) return this.continueOrSettle(run, turn.status === 'interrupted');
  }
  private settle(run: Run, aborted = false) {
    if (run.settling || run.disposed || !run.view.transcript.busy) return;
    run.settling = true;
    run.preventQueueStart = false;
    this.dispatch(run, { type: 'agent_settled', aborted, endedAtMs: Date.now() });
  }
  private clearQueuedTurnWait(run: Run) {
    if (run.queueWaitTimer) clearTimeout(run.queueWaitTimer);
    run.queueWaitTimer = undefined;
  }
  private async continueOrSettle(run: Run, aborted: boolean) {
    if (run.disposed || run.activeTurns.size) return;
    // Queue changes can race turn/completed. Codex advances accepted
    // submissions itself, so wait for its next turn/started notification
    // rather than starting a duplicate turn from Canvas.
    await this.refreshQueue(run).catch(error => this.error(error));
    if (run.disposed || run.activeTurns.size) return;
    if (aborted || run.preventQueueStart) {
      this.exitNotifications.cancel(run.thread.id);
      run.awaitingQueuedTurn = false;
      this.clearQueuedTurnWait(run);
      this.settle(run, aborted);
      return;
    }
    if (!run.awaitingQueuedTurn && !run.queued.length) {
      this.settle(run);
      return;
    }
    run.awaitingQueuedTurn = true;
    this.clearQueuedTurnWait(run);
    run.queueWaitTimer = setTimeout(() => { void this.queueStartTimedOut(run); }, 15_000);
    run.queueWaitTimer.unref();
  }
  private async queueStartTimedOut(run: Run) {
    run.queueWaitTimer = undefined;
    if (run.disposed || run.activeTurns.size || run.preventQueueStart) return;
    const submissions = await this.refreshQueue(run).catch(() => run.queued);
    if (run.disposed || run.activeTurns.size) return;
    // Ordinary follow-ups stay visible for the user to recover. Discard
    // synthetic entries that the native queue did not advance; never replay.
    await this.deleteExitSubmissions(run, submissions);
    if (run.disposed || run.activeTurns.size) return;
    run.awaitingQueuedTurn = false;
    this.settle(run);
    if (this.background.get(run.thread.id) === run && !run.view.transcript.busy &&
        !run.queued.length && !run.view.goalUnavailable && run.view.goal?.status !== 'active' && !this.exitNotifications.has(run.thread.id)) {
      void this.disposeRun(run);
    }
  }
  private async deleteExitSubmissions(run: Run, submissions: QueuedSubmission[]) {
    await Promise.all(submissions.flatMap(submission => isExitCallback(submission.clientUserMessageId, submission.input)
      ? [this.codex.request('thread/queue/delete', { threadId: run.thread.id, queuedSubmissionId: submission.id }).catch(() => {})] : []));
  }

  async stop(_reason = 'server shutdown') {
    this.stopped = true;
    clearTimeout(this.preloadTimer);
    clearInterval(this.lifecycleTimer);
    clearInterval(this.sleepRecoveryTimer);
    this.stopPreloadWatch();
    this.preloads.clear();
    this.previousPreviews.clear();
    this.nextTurnSettings.clear();
    this.usage.stop();
    for (const key of this.reviewJobs.keys()) this.cancelReviews(key);
    this.textWorker.close();
    this.exitNotifications.clear();
    this.stopExitTool?.();
    this.unsubscribeNotification(); this.unsubscribeNotice(); this.unsubscribeDisconnect();
    const runs = [...new Set([this.active, ...this.background.values()].filter((run): run is Run => !!run))];
    this.active = undefined; this.background.clear(); this.runs.clear();
    await Promise.all(runs.map(async run => {
      run.disposed = true;
      this.clearQueuedTurnWait(run);
      await this.deleteExitSubmissions(run, run.queued);
      if (_reason !== 'auto-update' && run.activeTurnId) await this.interruptTurn(run, run.activeTurnId).catch(error => this.error(error));
    }));
    await this.outputs.flush();
  }
}
