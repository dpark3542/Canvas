import type { Assistant, Block, ToolExecution, Transcript } from '../shared.ts';

export type ToolCall = Extract<Block, { type: 'toolCall' }>;
export type ToolState = 'pending' | 'running' | 'complete' | 'error' | 'incomplete';
type Kind = 'read' | 'search' | 'list' | 'edit' | 'write' | 'command' | 'other';
const kinds: Record<string, Kind> = { read: 'read', search: 'search', grep: 'search', find: 'search', list: 'list', ls: 'list', edit: 'edit', write: 'write', bash: 'command', powershell: 'command' };
export function toolKind(name: string): Kind { return Object.hasOwn(kinds, name) ? kinds[name] : 'other'; }
export function toolState(execution: ToolExecution | undefined, busy: boolean): ToolState {
  // A settled/aborted run must not leave a stale execution looking animated forever.
  if (execution?.record?.status === 'unfinished') return 'incomplete';
  if (execution?.running) return busy ? 'running' : 'incomplete';
  if (execution?.isError) return 'error';
  if (execution?.result || execution?.record?.status === 'ok') return 'complete';
  return busy ? 'pending' : 'incomplete';
}
export function toolArguments(args: unknown, execution?: ToolExecution) {
  return execution?.args && typeof execution.args === 'object' && Object.keys(execution.args).length ? execution.args : args;
}
export function toolPresentation(name: string, args: unknown, state: ToolState) {
  const values = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  // Extension tools that expose a command use the same compact terminal treatment.
  const knownKind = toolKind(name);
  const kind = knownKind === 'other' && typeof values.command === 'string' ? 'command' : knownKind;
  const working = state === 'running' || state === 'pending';
  const verbs: Record<Kind, [string, string, string]> = {
    read: ['Reading', 'Read', 'Read'], search: ['Searching', 'Searched', 'Search'], list: ['Listing', 'Listed', 'Directory listing'],
    edit: ['Editing', 'Edited', 'Edit'], write: ['Writing', 'Wrote', 'Write'], command: ['Running', 'Ran', 'Command'], other: ['Running', 'Called', 'Tool'],
  };
  let label = verbs[kind][working ? 0 : 1];
  if (state === 'error') label = `${verbs[kind][2]} failed`;
  if (state === 'incomplete') label = `${verbs[kind][2]} not completed`;
  const changes = Array.isArray(values.changes) ? values.changes as Array<{path?: unknown}> : [];
  const path = typeof values.path === 'string' ? values.path : typeof changes[0]?.path === 'string' ? changes[0].path : '';
  const pattern = typeof values.pattern === 'string' ? values.pattern : typeof values.query === 'string' ? values.query : '';
  const command = typeof values.command === 'string' ? values.command : '';
  const target = kind === 'command' ? command : kind === 'search' ? pattern || path : kind === 'other' ? name : path;
  const basename = path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1);
  const hint = kind === 'edit' && changes.length > 1 ? `${changes.length} files` : kind === 'read' || kind === 'edit' || kind === 'write' ? basename || path : target;
  const icon = kind === 'command' ? 'terminal' : kind === 'search' ? 'search' : kind === 'list' ? 'folder' : kind === 'edit' || kind === 'write' ? 'edit' : kind === 'read' ? 'file' : 'tool';
  return { kind, label, hint, target, icon, working } as const;
}
export function toolDuration(durationMs: number | undefined) {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) return '';
  if (durationMs < 1000) return '<1s';
  const seconds = Math.floor(durationMs / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Prefer the native item lifecycle over its optional execution-only duration. */
export function executionDuration(execution: ToolExecution | undefined): number | undefined {
  const started = execution?.startedAtMs, completed = execution?.completedAtMs;
  if (typeof started === 'number' && Number.isFinite(started) && typeof completed === 'number' && Number.isFinite(completed) && completed >= started) return completed - started;
  return execution?.durationMs;
}

/** Wall-clock span for a batch: parallel calls do not get added together. */
export function activityDuration(executions: Iterable<ToolExecution | undefined>): number | undefined {
  let earliest = Infinity, latest = -Infinity, fallback: number | undefined, count = 0;
  for (const execution of executions) {
    count++;
    const started = execution?.startedAtMs, completed = execution?.completedAtMs;
    if (typeof started === 'number' && Number.isFinite(started)) earliest = Math.min(earliest, started);
    if (typeof completed === 'number' && Number.isFinite(completed)) latest = Math.max(latest, completed);
    const duration = executionDuration(execution);
    if (duration !== undefined && Number.isFinite(duration) && duration >= 0) fallback = duration;
  }
  if (earliest !== Infinity && latest !== -Infinity && latest >= earliest) return latest - earliest;
  // A maximum/sum of several individual durations is not a reliable elapsed
  // time: the calls may have been parallel or separated by model work.
  return count === 1 ? fallback : undefined;
}

export type ActivityPart = { index: number } & ({ type: 'block'; block: Block } | { type: 'exploration'; blocks: Block[] });
export function activityParts(content: Assistant['content']): ActivityPart[] {
  const parts: ActivityPart[] = [];
  let group: Extract<ActivityPart, { type: 'exploration' }> | undefined;
  for (let index = 0; index < content.length; index++) {
    const block = content[index];
    if (!block) { group = undefined; continue; }
    if (block.type === 'toolCall' && ['read', 'search', 'list'].includes(toolKind(block.name))) {
      if (!group) { group = { type: 'exploration', index, blocks: [] }; parts.push(group); }
      group.blocks.push(block);
    } else if (block.type === 'thinking' && group) {
      // Retain reasoning chronologically without splitting adjacent exploration calls.
      group.blocks.push(block);
    } else {
      group = undefined;
      parts.push({ type: 'block', index, block });
    }
  }
  return parts;
}
export function explorationKind(call: ToolCall, tools: Transcript['tools']) {
  const kind = tools[call.id]?.group?.exploration ?? toolKind(call.name);
  return kind === 'read' || kind === 'search' || kind === 'list' ? kind : undefined;
}

export function integrationFor(call: ToolCall, tools: Transcript['tools']) {
  const execution = tools[call.id];
  if (execution?.group?.integration) return execution.group.integration;
  const details = execution?.result?.details;
  if (details && typeof details === 'object' && 'type' in details && details.type === 'mcpToolCall' && 'server' in details && typeof details.server === 'string') return details.server;
  return undefined;
}

export function integrationLabel(name: string) {
  const normalized = name.toLowerCase();
  if (normalized === 'openai_developer_docs' || normalized === 'openai-developer-docs' || normalized === 'openaideveloperdocs') return 'OpenAI Developer Docs';
  return name.replace(/[_-]+/g, ' ').replace(/^./, first => first.toUpperCase());
}

export function workToolSummary(calls: ToolCall[], tools: Transcript['tools']) {
  const explored = calls.filter(call => !!explorationKind(call, tools));
  const exploration = explorationSummary(explored, tools, false).hint;
  const count = (amount: number, verb: string, unit: string) => amount ? `${verb} ${amount} ${unit}${amount === 1 ? '' : 's'}` : '';
  const commands = calls.filter(call => !explorationKind(call, tools) && toolPresentation(call.name, toolArguments(call.arguments, tools[call.id]), 'complete').kind === 'command').length;
  const edits = calls.filter(call => toolKind(call.name) === 'edit' || toolKind(call.name) === 'write').reduce((total, call) => {
    const args = toolArguments(call.arguments, tools[call.id]);
    const changes = args && typeof args === 'object' && 'changes' in args ? args.changes : undefined;
    return total + (Array.isArray(changes) && changes.length ? changes.length : 1);
  }, 0);
  const integrations = new Set(calls.flatMap(call => { const integration = integrationFor(call, tools); return integration ? [integration] : []; })).size;
  const failed = calls.filter(call => toolState(tools[call.id], false) === 'error').length;
  const other = calls.filter(call => !explorationKind(call, tools) && !integrationFor(call, tools) && toolPresentation(call.name, toolArguments(call.arguments, tools[call.id]), 'complete').kind === 'other').length;
  return [exploration ? `Explored ${exploration}` : '', count(commands, 'Ran', 'command'), count(edits, 'Edited', 'file'), count(integrations, 'Used', 'integration'), count(other, 'Called', 'tool'), count(failed, '', 'failure').trim()].filter(Boolean).join(' · ');
}

export function explorationSummary(blocks: Block[], tools: Transcript['tools'], busy: boolean) {
  const calls = blocks.filter((b): b is ToolCall => b.type === 'toolCall');
  const states = calls.map(call => toolState(tools[call.id], busy));
  const working = states.some(s => s === 'running' || s === 'pending');
  const failed = states.filter(s => s === 'error').length;
  const incomplete = states.some(s => s === 'incomplete');
  const count = (kind: Kind, noun: string) => {
    const total = calls.filter(call => explorationKind(call, tools) === kind).length;
    return total ? `${total} ${noun}${total === 1 ? '' : noun === 'search' ? 'es' : 's'}` : '';
  };
  const directories = calls.filter(call => explorationKind(call, tools) === 'list').length;
  return {
    label: working ? 'Exploring' : incomplete ? 'Exploration not completed' : 'Explored',
    hint: [count('read', 'file'), count('search', 'search'), directories ? `${directories} ${directories === 1 ? 'directory' : 'directories'}` : ''].filter(Boolean).join(', '),
    working, failed, incomplete,
  };
}

// Only a small tail is materialized, even when a folded command retains megabytes.
// This is a display preview, never a replacement for the native result.
export function toolPreview(content: unknown, maxLines = 3, width = 180): string {
  if (!Array.isArray(content) || maxLines < 1 || width < 1) return '';
  const lines: string[] = [];
  for (let i = content.length - 1; i >= 0 && lines.length < maxLines; i--) {
    const block = content[i];
    if (block?.type !== 'text' || typeof block.text !== 'string') continue;
    const text: string = block.text;
    let end = text.length;
    if (text.endsWith('\n')) end--;
    while (end > 0 && lines.length < maxLines) {
      const start = text.lastIndexOf('\n', end - 1) + 1;
      const clipped = end - start > width;
      lines.unshift(text.slice(start, Math.min(end, start + width)).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '') + (clipped ? '…' : ''));
      end = start - 1;
    }
  }
  return lines.join('\n');
}
