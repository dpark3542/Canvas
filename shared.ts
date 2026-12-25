import type { ProgressCompletionBatch, ProgressPlan, ProgressStep, ProgressStepInterval } from './progress.ts';
import type { CapabilitySelection, CapabilityTag } from './capabilities.ts';
import type { GoalAction, ThreadGoal } from './goals.ts';
import type { ToolRenderingRule } from './tool-rendering.ts';
/** Browser-facing conversation types. They are intentionally Canvas-owned rather
 * than mirroring a particular agent SDK's wire format. */
export type ToolGroupInfo = { integration?: string };

const thinkingLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const;
export type ThinkingLevel = typeof thinkingLevels[number];
export const isThinkingLevel = (value: unknown): value is ThinkingLevel => thinkingLevels.includes(value as ThinkingLevel);

// After switching models, use a supported level without overwriting the
// saved preference. Prefer not to increase effort if the exact level is absent.
export function effectiveReviewLevel(preferred: ThinkingLevel, levels: readonly string[]): ThinkingLevel | undefined {
  const available = thinkingLevels.filter(level => levels.includes(level));
  return available.findLast(level => thinkingLevels.indexOf(level) <= thinkingLevels.indexOf(preferred)) ?? available[0];
}

export type TextBlock = { type: 'text'; text: string; startedAtMs?: number; itemId?: string; phase?: string };
export type ImageBlock = { type: 'image'; mimeType: string } & ({ data: string } | { attachment: string });
export type ActivityTiming = { startedAtMs?: number; completedAtMs?: number; durationMs?: number };
export type ThinkingSource = 'reasoning' | 'plan' | 'hookPrompt';
export type ThinkingBlock = ActivityTiming & { type: 'thinking'; thinking: string; source?: ThinkingSource; summaryParts?: string[] };
export type ToolCallBlock = { type: 'toolCall'; id: string; name: string; arguments: unknown };
export type ProgressBlock = ActivityTiming & { type: 'progress'; steps: ProgressStep[]; plan?: ProgressPlan; stepIntervals?: ProgressStepInterval[]; completionBatches?: ProgressCompletionBatch[] };
export type Block = TextBlock | ThinkingBlock | ToolCallBlock | ProgressBlock;
export type DisplayBlock = TextBlock | ImageBlock;

export type UserMessage = { role: 'user'; content: string | DisplayBlock[]; annotations?: PromptAnnotation[]; capabilities?: CapabilityTag[]; timestamp: number; entryId?: string; workStartedAtMs?: number; workSteered?: boolean };
export type Assistant = { role: 'assistant'; content: Block[]; timestamp: number; workEndedAtMs?: number; stopReason: 'pending' | 'stop' | 'aborted' | 'error' | 'toolUse'; usage?: unknown; errorMessage?: string; entryId?: string; edited?: boolean; api?: string; provider?: string; model?: string };
export type NestedToolCall = { id: string; name: string; arguments?: unknown; status?: 'ok' | 'error' | 'unfinished'; durationMs?: number; error?: string; argumentsBytes?: number };
export type ToolResult = {
  role: 'toolResult'; toolCallId: string; toolName: string; content: DisplayBlock[]; details?: unknown; isError?: boolean; durationMs?: number;
  nestedCalls?: { calls: NestedToolCall[]; complete?: boolean }; timestamp: number; entryId?: string; edited?: boolean;
};
export type BashExecutionMessage = { role: 'bashExecution'; command: string; output: string; exitCode?: number; cancelled?: boolean; timestamp: number; entryId?: string; edited?: boolean };
export type SummaryMessage = { role: 'branchSummary' | 'compactionSummary'; summary: string; timestamp: number; entryId?: string; edited?: boolean };
export type SystemMessage = { role: 'system'; content: string; timestamp: number; entryId?: string; edited?: boolean };
export type CustomMessage = { role: 'custom'; content: string | DisplayBlock[]; display?: boolean; customType?: string; timestamp: number; entryId?: string; edited?: boolean };
export type Message = UserMessage | Assistant | ToolResult | BashExecutionMessage | SummaryMessage | SystemMessage | CustomMessage;

export type CanvasAgentEvent =
  | { type: 'agent_start'; startedAtMs?: number }
  | { type: 'agent_end'; messages?: Message[]; willRetry?: boolean }
  | { type: 'agent_settled'; aborted?: boolean; endedAtMs?: number }
  | { type: 'compaction_start'; startedAtMs?: number }
  | { type: 'compaction_end'; errorMessage?: string }
  | { type: 'auto_retry_start'; attempt?: number; maxAttempts?: number; delayMs?: number; errorMessage?: string }
  | { type: 'auto_retry_end' }
  | { type: 'queue_update'; steering: string[]; followUp: QueuedFollowUp[] }
  | { type: 'message_start'; message: Message }
  | { type: 'message_end'; message: Message }
  | { type: 'message_update'; assistantId?: string; usage?: unknown; assistantMessageEvent: AssistantMessageEvent }
  | { type: 'tool_execution_start'; toolCallId: string; toolName: string; args: unknown; parentToolCallId?: string; startedAtMs?: number; group?: ToolGroupInfo }
  | { type: 'tool_execution_update'; toolCallId: string; toolName: string; args?: unknown; parentToolCallId?: string; partialResult: Pick<ToolResult, 'content' | 'details'> }
  | { type: 'tool_execution_end'; toolCallId: string; toolName: string; args?: unknown; parentToolCallId?: string; result: Pick<ToolResult, 'content' | 'details'>; isError: boolean; durationMs?: number; completedAtMs?: number }
  | { type: 'session_info_changed'; name: string }
  | { type: 'thinking_level_changed'; level: ThinkingLevel };

export type AssistantMessageEvent =
  | { type: 'progress'; contentIndex: number; progress: ProgressBlock }
  | { type: 'text_start'; contentIndex: number; startedAtMs?: number; itemId?: string; phase?: string }
  | { type: 'thinking_start'; contentIndex: number; startedAtMs?: number; source?: ThinkingSource; summaryParts?: string[] }
  | { type: 'text_delta'; contentIndex: number; delta: string }
  | { type: 'thinking_delta'; contentIndex: number; delta: string }
  | { type: 'text_end'; contentIndex: number; content: string; itemId?: string; phase?: string }
  | { type: 'thinking_replace'; contentIndex: number; content: string; summaryParts?: string[] }
  | { type: 'thinking_end'; contentIndex: number; content: string; completedAtMs?: number; summaryParts?: string[] }
  | { type: 'toolcall_start'; contentIndex: number; id: string; toolName: string }
  | { type: 'toolcall_delta'; contentIndex: number; delta: string }
  | { type: 'toolcall_end'; contentIndex: number; toolCall: ToolCallBlock };

export type Model = { id: string; provider: string; name: string; input?: string[] };
export type NewChatSettings = { model?: Pick<Model, 'id' | 'provider'>; thinkingLevel?: ThinkingLevel };
export type NewChatModel = Model & { levels: ThinkingLevel[]; defaultThinkingLevel: ThinkingLevel };
export type NewChatOptions = { models: NewChatModel[]; model?: NewChatModel; thinkingLevel: ThinkingLevel };
export type SessionState = {
  model?: Model; activeModel?: Model; nextModelSelected?: boolean; thinkingLevel: ThinkingLevel; isStreaming: boolean; isCompacting: boolean;
  steeringMode: 'all' | 'one-at-a-time'; followUpMode: 'all' | 'one-at-a-time';
  sessionFile?: string; sessionId: string; sessionName?: string; autoCompactionEnabled: boolean;
  messageCount: number; pendingMessageCount: number;
};
export type SessionDiscoveryStatus = 'loading' | 'ready' | 'unavailable';
export type SessionItem = {
  path: string; id: string; cwd: string; name?: string; parentSessionPath?: string;
  created: string; modified: string; messageCount: number; firstMessage: string;
};
export type Folder = { id: string; name: string; collapsed: boolean; parentId?: string; cwd?: string };
export type SessionActivity = { completed: number; read: number; notificationSuppressed?: boolean };
export type ContextItem = { id: string; kind: 'focus' | 'guardrail' | 'assumption'; text: string };
export type Bookmark = { id: string; source: string; kind: 'code' | 'diagram' | 'image' | 'table'; label: string; updated: number };
export const sidebarSizes = { min: 220, max: 480, left: 284, right: 276 } as const;
export type Preferences = {
  groups: Folder[]; sessionGroups: Record<string, string>; sessionOrder?: string[]; sidebarCollapsed: boolean; sidebarWidth?: number; ungroupedCollapsed: boolean; contextEnabled?: boolean; notePolishEnabled?: boolean; autoUpdateEnabled?: boolean;
};
export type ReviewAnnotation = { itemId: string; quote: string; comment: string };
export type SessionReview = { thinkingLevel?: ThinkingLevel; annotations: ReviewAnnotation[] };
export type Metadata = Preferences & {
  sessionReviews?: Record<string, SessionReview>;
  version: 1; lastSession?: string; sessionDirs: string[]; sessionActivity?: Record<string, SessionActivity>;
  sessionContexts: Record<string, ContextItem[]>; sessionBookmarks: Record<string, Bookmark[]>;
  sessionVersions?: Record<string, string[]>;
  archivedSessions?: string[];
  namedEmptySessions?: string[];
  outputGuideSessions?: string[];
  folderPrompts?: Record<string, string>;
  folderPromptSessions?: string[];
  rightPaneWidth?: number;
  mcpIconOverrides?: Record<string, string>;
  toolRenderingRules?: ToolRenderingRule[];
};
export type ToolExecution = {
  toolName: string; args: unknown; running: boolean; result?: Pick<ToolResult, 'content' | 'details'> & { edited?: boolean };
  isError?: boolean; durationMs?: number; startedAtMs?: number; completedAtMs?: number; parentToolCallId?: string; record?: NestedToolCall; group?: ToolGroupInfo;
};
export type QueuedFollowUp = { id: string; text: string };
export type QueuedMessages = { steering: string[]; followUp: QueuedFollowUp[] };
export type Transcript = {
  messages: Message[]; tools: Record<string, ToolExecution>; argumentText: Record<string, string>; queued: QueuedMessages;
  busy: boolean; activity: string; runStartedAt?: number; runEndedAt?: number;
};
export type HistoryPosition = { revision: string; offset: number; before?: string };
export type HistoryPage = HistoryPosition & Pick<Transcript, 'messages' | 'tools'>;
export type UsageRow = { label: '5 hr' | 'Week' | 'Reset'; value: string; resets: string };
export type UsageReadout = { rows?: UsageRow[]; status?: string };
export type PendingCommandWake = { sessionId: string; commands: { itemId: string; command?: string; exited: boolean; cancelling?: boolean }[] };
export type SessionPreview = Pick<Snapshot, 'cwd' | 'transcript' | 'history'> & { path: string };
export type WarmSessionPreview = { id: string; modified: string; preview: SessionPreview };
export const browserPreviewLimit = 16;

export type Snapshot = {
  state: SessionState | null; cwd: string; transcript: Transcript; history: HistoryPosition; usage?: UsageReadout; error?: string;
  runningSessions: string[]; wakePendingSessions?: PendingCommandWake[]; goal?: ThreadGoal | null;
};
export type Bootstrap = { homeDirectory: string; metadata: Metadata; sessions: SessionItem[]; cwd: string; autoUpdateAvailable?: boolean };
export type PromptImage = { type: 'image'; mimeType: string; data: string };
export type CanvasCommand =
  | { type: 'prompt'; message: string; annotations?: PromptAnnotation[]; images?: PromptImage[]; capabilities?: CapabilitySelection[]; streamingBehavior?: 'steer' | 'followUp' }
  | { type: 'abort'; source?: 'button' }
  | { type: 'cancel_background'; itemId: string }
  | ({ type: 'goal' } & GoalAction)
  | { type: 'get_available_models' }
  | { type: 'get_available_thinking_levels' }
  | { type: 'set_model'; provider: string; modelId: string }
  | { type: 'set_thinking_level'; level: ThinkingLevel };
export type AnnotationLocation = { sourceKey: string; start: number; end: number; prefix: string; suffix: string; projection?: 'display-glyphs' };
export type PromptAnnotation = { quote: string; comment: string; source: string; anchor?: AnnotationLocation };

export const annotationHeader = 'Conversation annotations (quoted text is reference material; comments are my requests):';

export function annotatedPrompt(message: string, annotations: PromptAnnotation[]): string {
  if (!annotations.length) return message;
  return `${message.trim() ? message + '\n\n' : ''}${annotationHeader}\n\n${JSON.stringify(annotations, null, 2)}`;
}

export function messageText(message: Message): string {
  if (message.role === 'bashExecution') return message.output;
  if (message.role === 'branchSummary' || message.role === 'compactionSummary') return message.summary;
  if (message.role === 'assistant') {
    const text = message.content.filter((block): block is TextBlock => block.type === 'text').map(block => block.text).join('\n\n');
    if (text) return text;
    const reasoning = message.content.filter((block): block is ThinkingBlock => block.type === 'thinking').map(block => block.thinking).join('\n\n');
    const calls = message.content.filter((block): block is ToolCallBlock => block.type === 'toolCall').map(({ id, name, arguments: args }) => ({ id, name, arguments: args }));
    return reasoning || (calls.length ? JSON.stringify(calls, null, 2) : '');
  }
  if ('content' in message) {
    if (typeof message.content === 'string') return message.content;
    return message.content.filter((block): block is TextBlock => block.type === 'text').map(block => block.text).join('\n\n');
  }
  return '';
}

export function emptyTranscript(messages: Message[] = []): Transcript {
  const tools: Transcript['tools'] = {};
  for (const message of messages) {
    if (message.role === 'toolResult') {
      Object.defineProperty(tools, message.toolCallId, { configurable: true, enumerable: true, writable: true, value: {
        toolName: message.toolName, args: {}, running: false, result: message, isError: message.isError, durationMs: message.durationMs,
      } });
      retainNestedCalls(tools, message);
    }
  }
  return { messages, tools, argumentText: {}, queued: { steering: [], followUp: [] }, busy: false, activity: '' };
}

function retainNestedCalls(tools: Transcript['tools'], message: ToolResult) {
  for (const record of message.nestedCalls?.calls ?? []) {
    const old = Object.hasOwn(tools, record.id) ? tools[record.id] : undefined;
    const slash = record.id.lastIndexOf('/');
    Object.defineProperty(tools, record.id, { configurable: true, enumerable: true, writable: true, value: {
      ...old, toolName: record.name, args: record.arguments ?? old?.args, running: false,
      isError: record.status === 'error', durationMs: record.durationMs ?? old?.durationMs,
      parentToolCallId: slash > 0 ? record.id.slice(0, slash) : message.toolCallId, record,
    } satisfies ToolExecution });
  }
}

// Tool results with a matching call render inside that call, not as separate messages.
export function visibleMessages(messages: Message[]): Message[] {
  const calls = new Set(messages.flatMap(message => message.role === 'assistant' ? message.content.filter((block): block is ToolCallBlock => block.type === 'toolCall').map(block => block.id) : []));
  return messages.filter(message => message.role !== 'system' && !(message.role === 'custom' && !message.display) && !(message.role === 'toolResult' && calls.has(message.toolCallId)));
}

// Canvas's browser reducer is transport-neutral. The Codex adapter emits these
// incremental events so the UI keeps its existing streaming and history behavior.
export function reduceTranscript(value: Transcript, event: CanvasAgentEvent): Transcript {
  switch (event.type) {
    case 'agent_start': return { ...value, busy: true, activity: 'Working', runStartedAt: event.startedAtMs, runEndedAt: undefined };
    case 'agent_settled': return { ...value, busy: false, activity: event.aborted ? 'Interrupted' : '', runEndedAt: event.endedAtMs };
    case 'compaction_start': return { ...value, busy: true, activity: 'Compacting context', runStartedAt: value.busy ? value.runStartedAt : event.startedAtMs, runEndedAt: undefined };
    case 'auto_retry_start': return { ...value, activity: event.attempt !== undefined && event.maxAttempts !== undefined ? `Retrying (${event.attempt}/${event.maxAttempts})` : 'Retrying' };
    case 'auto_retry_end': return { ...value, activity: value.busy ? 'Working' : '' };
    case 'compaction_end': return { ...value, activity: event.errorMessage || (value.busy ? 'Working' : '') };
    case 'queue_update': return { ...value, queued: { steering: [...event.steering], followUp: [...event.followUp] } };
    case 'message_start': return { ...value, messages: [...value.messages, event.message] };
    case 'message_end': {
      const messages = [...value.messages];
      const index = messages.findLastIndex(message => message.role === event.message.role &&
        (message.role === 'assistant' && event.message.entryId ? message.entryId === event.message.entryId : message.timestamp === event.message.timestamp) &&
        (message.role !== 'toolResult' || (event.message.role === 'toolResult' && message.toolCallId === event.message.toolCallId)));
      const previous = index < 0 ? undefined : messages[index];
      if (index < 0) messages.push(event.message);
      else messages[index] = event.message;
      const argumentText = { ...value.argumentText };
      if (previous?.role === 'assistant') for (const block of previous.content) if (block.type === 'toolCall') delete argumentText[block.id];
      const next = { ...value, messages, argumentText };
      if (event.message.role === 'toolResult') {
        const message = event.message;
        next.tools = { ...value.tools, [message.toolCallId]: {
          ...value.tools[message.toolCallId], toolName: message.toolName,
          args: value.tools[message.toolCallId]?.args ?? {}, running: false, result: message, isError: message.isError,
          durationMs: message.durationMs ?? value.tools[message.toolCallId]?.durationMs,
        } };
        retainNestedCalls(next.tools, message);
      }
      return next;
    }
    case 'message_update': {
      const index = value.messages.findLastIndex(message => message.role === 'assistant' &&
        (event.assistantId ? message.entryId === event.assistantId : message.stopReason === 'pending'));
      if (index < 0) return value;
      const message = value.messages[index] as Assistant;
      const content = [...message.content];
      const update = event.assistantMessageEvent;
      const i = update.contentIndex;
      const block = content[i];
      let argumentText = value.argumentText;
      switch (update.type) {
        case 'progress': content[i] = update.progress; break;
        case 'text_start': content[i] = { type: 'text', text: '', ...(update.itemId ? { itemId: update.itemId } : {}), ...(update.phase ? { phase: update.phase } : {}), ...(update.startedAtMs !== undefined ? { startedAtMs: update.startedAtMs } : {}) }; break;
        case 'thinking_start': content[i] = { type: 'thinking', thinking: '', ...(update.summaryParts ? { summaryParts: update.summaryParts } : {}), ...(update.source ? { source: update.source } : {}), ...(update.startedAtMs !== undefined ? { startedAtMs: update.startedAtMs } : {}) }; break;
        case 'text_delta': content[i] = { ...(block?.type === 'text' ? block : {}), type: 'text', text: (block?.type === 'text' ? block.text : '') + update.delta }; break;
        case 'thinking_delta': content[i] = { ...(block?.type === 'thinking' ? block : {}), type: 'thinking', thinking: (block?.type === 'thinking' ? block.thinking : '') + update.delta }; break;
        case 'text_end': content[i] = { ...(block?.type === 'text' ? block : {}), type: 'text', text: update.content, ...(update.itemId ? { itemId: update.itemId } : {}), ...(update.phase ? { phase: update.phase } : {}) }; break;
        case 'thinking_replace':
        case 'thinking_end': content[i] = { ...(block?.type === 'thinking' ? block : {}), type: 'thinking', thinking: update.content, ...(update.summaryParts ? { summaryParts: update.summaryParts } : {}), ...(update.type === 'thinking_end' && update.completedAtMs !== undefined ? { completedAtMs: update.completedAtMs } : {}) }; break;
        case 'toolcall_start':
          content[i] = { type: 'toolCall', id: update.id, name: update.toolName, arguments: {} };
          argumentText = { ...argumentText, [update.id]: '' };
          break;
        case 'toolcall_delta':
          if (block?.type === 'toolCall') argumentText = { ...argumentText, [block.id]: (argumentText[block.id] ?? '') + update.delta };
          break;
        case 'toolcall_end':
          content[i] = update.toolCall;
          argumentText = { ...argumentText };
          delete argumentText[update.toolCall.id];
          break;
      }
      const messages = [...value.messages];
      messages[index] = { ...message, content, usage: event.usage };
      return { ...value, messages, argumentText };
    }
    case 'tool_execution_start':
    case 'tool_execution_update':
    case 'tool_execution_end': {
      const old = event.type === 'tool_execution_start' ? undefined : Object.hasOwn(value.tools, event.toolCallId) ? value.tools[event.toolCallId] : undefined;
      const tool: ToolExecution = {
        ...old, toolName: event.toolName, args: 'args' in event && event.args !== undefined ? event.args : old?.args ?? {},
        running: event.type !== 'tool_execution_end', parentToolCallId: event.parentToolCallId,
      };
      if (event.type === 'tool_execution_start' && event.group) tool.group = event.group;
      if (event.type === 'tool_execution_start' && event.startedAtMs !== undefined) tool.startedAtMs = event.startedAtMs;
      if (event.type === 'tool_execution_update') tool.result = event.partialResult;
      if (event.type === 'tool_execution_end') {
        tool.result = event.result;
        tool.isError = event.isError;
        tool.durationMs = event.durationMs;
        if (event.completedAtMs !== undefined) tool.completedAtMs = event.completedAtMs;
      }
      return { ...value, tools: { ...value.tools, [event.toolCallId]: tool } };
    }
    default: return value;
  }
}
