import type { JsonAgentSessionEvent, SessionInfo } from '@earendil-works/pi-coding-agent';
import type { ThinkingLevel } from '@earendil-works/pi-agent-core';

export type PiEvent = JsonAgentSessionEvent;
export type Message = Extract<PiEvent, { type: 'message_end' }>['message'] & { entryId?: string; edited?: boolean };
export type Assistant = Extract<Message, { role: 'assistant' }>;
export type Block = Assistant['content'][number];
export type ToolResult = Extract<Message, { role: 'toolResult' }>;
// Model definitions can contain provider headers. Only these display fields cross HTTP.
export type Model = { id: string; provider: string; name: string; input?: string[] };
export type SessionState = {
  model?: Model; thinkingLevel: ThinkingLevel; isStreaming: boolean; isCompacting: boolean;
  steeringMode: 'all' | 'one-at-a-time'; followUpMode: 'all' | 'one-at-a-time';
  sessionFile?: string; sessionId: string; sessionName?: string; autoCompactionEnabled: boolean;
  messageCount: number; pendingMessageCount: number;
};
export type SessionItem = Omit<SessionInfo, 'created' | 'modified' | 'allMessagesText'> & {
  created: string; modified: string;
};
export type Folder = { id: string; name: string; collapsed: boolean; parentId?: string };
export type SessionActivity = { completed: number; read: number };
export type ContextItem = { id: string; kind: 'focus' | 'guardrail' | 'assumption'; text: string };
export type Bookmark = { id: string; source: string; kind: 'code' | 'diagram'; label: string; updated: number };
export type Preferences = {
  // Keep the v1 storage keys so existing folder assignments need no migration.
  groups: Folder[];
  sessionGroups: Record<string, string>;
  sidebarCollapsed: boolean;
  sidebarWidth?: number;
  ungroupedCollapsed: boolean;
};
export type Metadata = Preferences & {
  version: 1; lastSession?: string; sessionDirs: string[]; sessionActivity?: Record<string, SessionActivity>;
  sessionContexts: Record<string, ContextItem[]>;
  sessionBookmarks: Record<string, Bookmark[]>;
};
export type ToolExecution = {
  toolName: string; args: unknown; running: boolean; result?: Pick<ToolResult, 'content' | 'details'> & { edited?: boolean };
  isError?: boolean; durationMs?: number; parentToolCallId?: string;
  record?: NonNullable<ToolResult['nestedCalls']>['calls'][number];
};
export type QueuedMessages = { steering: string[]; followUp: string[] };
export type Transcript = {
  messages: Message[];
  tools: Record<string, ToolExecution>;
  argumentText: Record<string, string>;
  queued: QueuedMessages;
  busy: boolean;
  activity: string;
  // Canvas observes these locally; Pi remains the source of native tool timings.
  runStartedAt?: number;
  runEndedAt?: number;
};
export type HistoryPosition = { revision: string; offset: number; before?: string };
export type HistoryPage = HistoryPosition & Pick<Transcript, 'messages' | 'tools'>;
export type Snapshot = {
  state: SessionState | null;
  cwd: string;
  transcript: Transcript;
  history: HistoryPosition;
  usage?: string[];
  error?: string;
  // A session can continue in-process while the browser changes views.
  runningSessions: string[];
};
export type Bootstrap = { metadata: Metadata; sessions: SessionItem[]; cwd: string };
export type PromptImage = { type: 'image'; mimeType: string; data: string };
export type CanvasCommand =
  | { type: 'prompt'; message: string; images?: PromptImage[]; streamingBehavior?: 'steer' | 'followUp' }
  | { type: 'abort' }
  | { type: 'get_available_models' }
  | { type: 'get_available_thinking_levels' }
  | { type: 'set_model'; provider: string; modelId: string }
  | { type: 'set_thinking_level'; level: SessionState['thinkingLevel'] };
export type PromptAnnotation = { quote: string; comment: string; source: string };
export function annotatedPrompt(message: string, annotations: PromptAnnotation[]): string {
  if (!annotations.length) return message;
  const notes = annotations.map((note, index) => `${index + 1}. ${note.source}\nQuoted text: ${JSON.stringify(note.quote)}\nMy comment: ${note.comment}`).join('\n\n');
  return `${message.trim() ? message + '\n\n' : ''}Conversation annotations (quoted text is reference material; comments are my requests):\n\n${notes}`;
}
export function messageText(message: Message): string {
  if (message.role === 'bashExecution') return message.output;
  if (message.role === 'branchSummary' || message.role === 'compactionSummary') return message.summary;
  if (typeof message.content === 'string') return message.content;
  const text = message.content.filter(b => b?.type === 'text').map(b => b.text).join('\n\n');
  if (text || message.role !== 'assistant') return text;
  const reasoning = message.content.filter(b => b?.type === 'thinking').map(b => b.thinking).join('\n\n');
  const calls = message.content.filter(b => b?.type === 'toolCall').map(({ id, name, arguments: args }) => ({ id, name, arguments: args }));
  return reasoning || (calls.length ? JSON.stringify(calls, null, 2) : '');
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
// Use the same display projection for history cursors and live browser messages.
export function visibleMessages(messages: Message[]): Message[] {
  const calls = new Set(messages.flatMap(m => m.role === 'assistant' ? m.content.filter(b => b?.type === 'toolCall').map(b => b.id) : []));
  return messages.filter(m => m.role !== 'system' && !(m.role === 'custom' && !m.display) && !(m.role === 'toolResult' && calls.has(m.toolCallId)));
}

// Native Pi stream updates are delta-only. End events always win over partial data.
export function reduceTranscript(value: Transcript, event: PiEvent): Transcript {
  switch (event.type) {
    case 'agent_start': return { ...value, busy: true, activity: 'Working', runStartedAt: Date.now(), runEndedAt: undefined };
    case 'agent_settled': return { ...value, busy: false, activity: event.aborted ? 'Interrupted' : '', runEndedAt: value.runStartedAt ? Date.now() : undefined };
    case 'compaction_start': return { ...value, busy: true, activity: 'Compacting context', runStartedAt: value.runStartedAt ?? Date.now(), runEndedAt: undefined };
    case 'auto_retry_start': return { ...value, busy: true, activity: `Retrying (${event.attempt}/${event.maxAttempts})` };
    case 'compaction_end':
      return { ...value, activity: event.errorMessage || (value.busy ? 'Working' : '') };
    case 'queue_update':
      return { ...value, queued: { steering: [...event.steering], followUp: [...event.followUp] } };
    case 'message_start':
      return { ...value, messages: [...value.messages, event.message] };
    case 'message_end': {
      const messages = [...value.messages];
      const index = messages.findLastIndex(m => m.role === event.message.role && m.timestamp === event.message.timestamp &&
        (m.role !== 'toolResult' || (event.message.role === 'toolResult' && m.toolCallId === event.message.toolCallId)));
      const previous = index < 0 ? undefined : messages[index];
      if (index < 0) messages.push(event.message);
      else messages[index] = event.message;
      const argumentText = { ...value.argumentText };
      if (previous?.role === 'assistant') {
        for (const block of previous.content) if (block?.type === 'toolCall') delete argumentText[block.id];
      }
      const next = { ...value, messages, argumentText };
      if (event.message.role === 'toolResult') {
        const m = event.message;
        next.tools = { ...value.tools, [m.toolCallId]: {
          ...value.tools[m.toolCallId], toolName: m.toolName,
          args: value.tools[m.toolCallId]?.args ?? {}, running: false, result: m, isError: m.isError,
          durationMs: m.durationMs ?? value.tools[m.toolCallId]?.durationMs,
        } };
        retainNestedCalls(next.tools, m);
      }
      return next;
    }
    case 'message_update': {
      const index = value.messages.findLastIndex(m => m.role === 'assistant' && m.stopReason === 'pending');
      if (index < 0) return value;
      const message = value.messages[index] as Assistant;
      const content = [...message.content];
      const update = event.assistantMessageEvent;
      let argumentText = value.argumentText;
      if ('contentIndex' in update) {
        const i = update.contentIndex;
        const block = content[i];
        switch (update.type) {
          case 'text_start': content[i] = { type: 'text', text: '' }; break;
          case 'thinking_start': content[i] = { type: 'thinking', thinking: '' }; break;
          case 'text_delta': content[i] = { type: 'text', text: (block?.type === 'text' ? block.text : '') + update.delta }; break;
          case 'thinking_delta': content[i] = { type: 'thinking', thinking: (block?.type === 'thinking' ? block.thinking : '') + update.delta }; break;
          case 'text_end': content[i] = { type: 'text', text: update.content }; break;
          case 'thinking_end': content[i] = { type: 'thinking', thinking: update.content }; break;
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
        ...old, toolName: event.toolName, args: 'args' in event ? event.args : old?.args ?? {},
        running: event.type !== 'tool_execution_end',
        parentToolCallId: event.parentToolCallId,
      };
      if (event.type === 'tool_execution_update') tool.result = event.partialResult;
      if (event.type === 'tool_execution_end') {
        tool.result = event.result;
        tool.isError = event.isError;
        tool.durationMs = event.durationMs;
      }
      return { ...value, tools: { ...value.tools, [event.toolCallId]: tool } };
    }
    default: return value;
  }
}
