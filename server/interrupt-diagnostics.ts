import type { CodexNotification } from './codex.ts';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
const oneOf = (value: unknown, allowed: string[]) => typeof value === 'string' && allowed.includes(value) ? value : 'unknown';
const hookEvents = ['preModelRequest', 'postModelRequest', 'preToolUse', 'permissionRequest', 'postToolUse', 'preCompact', 'postCompact', 'sessionStart', 'sessionEnd', 'userPromptSubmit', 'subagentStart', 'subagentStop', 'stop', 'interrupt'];
const itemTypes = ['userMessage', 'agentMessage', 'reasoning', 'commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall', 'webSearch', 'plan', 'contextCompaction', 'hookPrompt', 'collabAgentToolCall', 'subAgentActivity'];
const reviewStates = ['approved', 'denied', 'timedOut', 'aborted', 'inProgress'];
const hookStates = ['running', 'completed', 'failed', 'blocked', 'stopped'];
const errorCodes = ['contextWindowExceeded', 'sessionBudgetExceeded', 'usageLimitExceeded', 'apiKeySpendLimitExceeded', 'projectSpendLimitExceeded', 'organizationSpendLimitExceeded', 'rateLimitExceeded', 'flexUnavailable', 'serverOverloaded', 'modelNotFound', 'policyCapacityUnavailable', 'cyberPolicy', 'bioPolicy', 'misalignmentPolicyViolation', 'tooManyDenials', 'internalServerError', 'unauthorized', 'badRequest', 'threadRollbackFailed', 'sandboxError', 'other', 'inferenceHookDenied', 'httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts', 'activeTurnNotSteerable'];

export function nativeErrorCategory(value: unknown): string {
  if (typeof value === 'string') return oneOf(value, errorCodes);
  const key = Object.keys(record(value)).find(key => errorCodes.includes(key));
  if (!key) return 'unknown';
  const status = record(record(value)[key]).httpStatusCode;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? key + ' (HTTP ' + status + ')' : key;
}

type Event = { at: number; label: string };
type Trace = { startedAt: number; epoch: number; events: Event[]; hooks: Record<string, number>; reviews: Record<string, number>; rejectedRequests: Record<string, number>; retryErrors: number; nativeError?: string; commands: number; checkpoint?: string; };
/** Bounded metadata-only flight recorder. Never retains command text, hook
 * output, model messages, credentials, or review rationale. */
export class TurnDiagnostics {
  private traces = new Map<string, Trace>();
  private key(threadId: string, turnId: string) { return threadId + '\0' + turnId; }
  start(threadId: string, turnId: string, epoch: number, at: number) {
    const key = this.key(threadId, turnId);
    let trace = this.traces.get(key);
    if (!trace) {
      if (this.traces.size >= 128) this.traces.delete(this.traces.keys().next().value!);
      trace = { startedAt: at, epoch, events: [], hooks: {}, reviews: {}, rejectedRequests: {}, retryErrors: 0, commands: 0 };
      this.traces.set(key, trace);
    } else trace.startedAt = Math.min(trace.startedAt, at);
    return trace;
  }
  observe(notification: CodexNotification, epoch: number, now = Date.now()) {
    const { method, params } = notification;
    const thread = params.threadId, turn = params.turnId ?? record(params.turn).id;
    if (typeof thread !== 'string' || typeof turn !== 'string' || method === 'turn/completed') return;
    let label: string | undefined;
    if (method === 'turn/started') label = 'turn started';
    else if (method === 'item/started' || method === 'item/completed') {
      const item = record(params.item);
      label = oneOf(item.type, itemTypes) + (method === 'item/started' ? ' started' : ' completed');
    } else if (method === 'hook/started' || method === 'hook/completed') {
      const hook = record(params.run);
      label = oneOf(hook.eventName, hookEvents) + ' hook ' + oneOf(hook.status, hookStates);
    } else if (method === 'item/autoApprovalReview/started' || method === 'item/autoApprovalReview/completed') {
      label = 'Auto Review ' + oneOf(record(params.review).status, reviewStates);
    } else if (method === 'canvas/unsupportedClientRequest') {
      label = 'Canvas rejected client request: ' + oneOf(params.requestMethod, [
        'item/commandExecution/requestApproval', 'item/fileChange/requestApproval',
        'item/permissions/requestApproval', 'item/tool/requestUserInput', 'mcpServer/elicitation/request', 'item/tool/call',
      ]);
    } else if (method === 'error') label = 'native error ' + nativeErrorCategory(record(params.error).codexErrorInfo) + (params.willRetry === true ? ' (retrying)' : '');
    else if (method === 'turn/plan/updated') label = 'plan updated';
    // Delta bodies and other high-volume notifications are not retained.
    if (!label) return;
    const trace = this.start(thread, turn, epoch, now);
    trace.events.push({ at: now, label });
    if (trace.events.length > 8) trace.events.shift();
    if (method === 'hook/completed') trace.hooks[label] = (trace.hooks[label] ?? 0) + 1;
    if (method === 'canvas/unsupportedClientRequest') trace.rejectedRequests[label] = (trace.rejectedRequests[label] ?? 0) + 1;
    if (method === 'item/autoApprovalReview/completed') trace.reviews[label] = (trace.reviews[label] ?? 0) + 1;
    if (method === 'item/started' && record(params.item).type === 'commandExecution') trace.commands++;
    if (method === 'error') {
      if (params.willRetry === true) trace.retryErrors++;
      else trace.nativeError = nativeErrorCategory(record(params.error).codexErrorInfo);
    }
  }
  checkpoint(threadId: string, turnId: string, status: 'requested' | 'accepted' | 'failed') {
    const trace = this.traces.get(this.key(threadId, turnId));
    if (trace) trace.checkpoint = status;
  }
  finish(threadId: string, turnId: string) {
    const key = this.key(threadId, turnId), trace = this.traces.get(key);
    this.traces.delete(key);
    return trace;
  }
}
export function interruptionSummary(trace: Trace | undefined, epoch: number, now: number, error: unknown, source: 'notification' | 'history' | 'admission') {
  const format = (data?: Record<string, number>) => Object.entries(data ?? {}).map(([name, count]) => name + ' ×' + count).join(', ') || 'none observed';
  const last = trace?.events.at(-1);
  return [
    '  Detected via: ' + source,
    '  Last event: ' + (last ? last.label + ' (' + Math.max(0, Math.round((now - last.at) / 1000)) + 's before detection)' : 'none observed'),
    '  Connection: ' + (trace ? trace.epoch === epoch ? 'same app-server connection' : 'app-server disconnected/replaced' : 'unknown'),
    '  Native error: ' + (error ? nativeErrorCategory(error) : trace?.nativeError ?? 'none reported') + (trace?.retryErrors ? '; retries: ' + trace.retryErrors : ''),
    '  Commands started: ' + (trace?.commands ?? 0) + '; progress checkpoint: ' + (trace?.checkpoint ?? 'none observed'),
    '  Hooks: ' + format(trace?.hooks) + '; Auto Review: ' + format(trace?.reviews),
    ...(trace && Object.keys(trace.rejectedRequests).length ? ['  ' + format(trace.rejectedRequests)] : []),
  ].join('\n');
}
