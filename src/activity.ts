import { compilerToolIcon, shellExecutableName, renderToolHeadline, type ToolRenderingRule } from '../tool-rendering.ts';
import { selectToolRenderingRule, builtinShellHeadline, shellHeadlineArguments, shellFileRead, shellFileEdit, shellInspection, shellDisplayProducer, shellDisplaySteps, simpleShellArgs, partialShellExecutable, isSqliteCommand, type ShellDisplayStep } from './tool-renderers.ts';
import { shellCommandLabel } from './shell-command.ts';
import { isPythonCommand } from './python-command.ts';
import { formatDuration, wholeSeconds } from './duration.ts';
export { shellCommandLabel } from './shell-command.ts';
import type { ActivityTiming, Block, ToolExecution, Transcript } from '../shared.ts';

export type ToolCall = Extract<Block, { type: 'toolCall' }>;
export type ToolState = 'pending' | 'running' | 'complete' | 'error' | 'incomplete';
type Kind = 'read' | 'search' | 'list' | 'edit' | 'write' | 'command' | 'sleep' | 'other';
const kinds: Record<string, Kind> = { read: 'read', search: 'search', grep: 'search', find: 'search', list: 'list', ls: 'list', edit: 'edit', write: 'write', bash: 'command', powershell: 'command', sleep: 'sleep', 'clock.sleep': 'sleep' };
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
// Recognize only a single literal sleep, not commands with extra effects.
function shellSleepDuration(command: string) {
  const inner = shellCommandLabel(command);
  const unix = /^(?:(?:\/usr\/bin\/|\/bin\/)?sleep)\s+(\d+(?:\.\d+)?|\.\d+)([smhd]?)$/.exec(inner);
  if (unix) return Number(unix[1]) * ({ s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, '': 1_000 }[unix[2]]!);
  const powershell = /^(?:Start-Sleep|sleep)\s+-(Seconds|Milliseconds)\s+(\d+(?:\.\d+)?|\.\d+)$/i.exec(inner);
  if (powershell) return Number(powershell[2]) * (powershell[1].toLowerCase() === 'milliseconds' ? 1 : 1_000);
}
function requestedSleep(durationMs: unknown) {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return '';
  return durationMs < 1000 ? formatDuration(durationMs) : `${durationMs / 1000}s`;
}
type SingleToolPresentation = ReturnType<typeof baseToolPresentation> & { customIcon?: string; customHeadline?: true; rule?: ToolRenderingRule };
export type DisplayStep = ShellDisplayStep & { presentation: SingleToolPresentation };
export type ToolPresentation = SingleToolPresentation & { steps?: DisplayStep[] };

// Split the untouched native command before any rule can rename or
// reclassify it. A compound call owns one result/timing; only its individual
// invocations have formatting rules.
export function toolPresentation(name: string, args: unknown, state: ToolState, rules: readonly ToolRenderingRule[] = [], server?: string, clock?: { startedAtMs?: number; now: number }): ToolPresentation {
  const values = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  const command = typeof values.command === 'string' ? values.command : undefined;
  const steps = command && !server && ['bash', 'powershell', 'commandExecution'].includes(name) ? shellDisplaySteps(command) : undefined;
  if (steps && command) {
    const working = state === 'running' || state === 'pending';
    return { kind: 'command', icon: 'terminal', working, target: command,
      label: state === 'error' ? 'Command failed' : state === 'incomplete' ? 'Command not completed' : working ? 'Running' : 'Ran',
      hint: `${steps.length} commands`, steps: steps.map(step => ({
        ...step, presentation: singleToolPresentation(name, { ...values, command: step.headlineCommand }, 'complete', rules),
      })) };
  }
  return singleToolPresentation(name, args, state, rules, server, clock);
}

function singleToolPresentation(name: string, args: unknown, state: ToolState, rules: readonly ToolRenderingRule[], server?: string, clock?: { startedAtMs?: number; now: number }): SingleToolPresentation {
  const presentation = baseToolPresentation(name, args, state, clock);
  const command = presentation.kind === 'command' ? presentation.target : 'sourceCommand' in presentation ? presentation.sourceCommand ?? '' : '';
  const shell = !server && ['bash', 'powershell', 'commandExecution'].includes(name);
  const rule = selectToolRenderingRule(rules, name, command, server, shell);
  const parsed = shell ? shellHeadlineArguments(command, args) : undefined;
  const builtin = parsed && !rule && presentation.kind === 'command' ? builtinShellHeadline(parsed) : undefined;
  const headlineRule = rule ?? builtin;
  if (!headlineRule) return presentation;
  const displayCommand = shell ? shellDisplayProducer(command) : command;
  const phase = builtin?.phases ? builtin.phases[state === 'pending' || state === 'running' ? 'working' : state] : presentation.label;
  const values: Record<string, string> = { name, command: shellCommandLabel(displayCommand), target: presentation.hint, phase };
  // Custom rules have priority. Built-ins share the same template engine
  // but leave command, output formatting, and actual native args untouched.
  const headline = renderToolHeadline(headlineRule, parsed ?? args, values);
  // Keep native phase styling (including the live shimmer) for bundled
  // descriptive headlines. They all begin with the actual native phase.
  if (builtin) return headline?.startsWith(phase + ' ') ? {
    ...presentation, label: !builtin.phases && (state === 'error' || state === 'incomplete') ? phase + ':' : phase,
    hint: headline.slice(phase.length + 1), customHeadline: true as const,
  } : presentation;
  return { ...presentation, ...(headline && { label: '', hint: headline, customHeadline: true as const }), customIcon: rule?.icon, rule };
}
function executableToolIcon(command: string) {
  // Native shell tools are historically named bash even on Windows.
  const args = simpleShellArgs(shellCommandLabel(command).replace(/^&[ \t]+/, ''));
  const partial = partialShellExecutable(command);
  const first = shellExecutableName(args?.[0] ?? partial ?? '');
  // The Git icon belongs to the executable, not to a list of recognized
  // subcommands. Unrecognized operations keep their complete shell headline.
  if (first === 'git') return 'git';
  if (isSqliteCommand(command)) return 'sqlite';
  if (partial && /^(?:rg|grep|which|whereis|locate|plocate|mlocate|fd|fdfind|get-command)$/.test(first)) return 'search';
  if (partial && /^(?:ls|dir|get-childitem|gci)$/.test(first)) return 'folder';
  if (partial && /^(?:cat|nl|head|tail|get-content)$/.test(first)) return 'file';
  if (partial && /^(?:sleep|start-sleep)$/.test(first)) return 'sleep';
  if (first === 'node' || first === 'nodejs') return 'node';
  if (/^(?:java|javac|jshell|jar|javap|javadoc)$/.test(first)) return 'java';
  const runner = first === 'corepack' ? shellExecutableName(args?.[1] ?? '') : first;
  if (runner === 'npm' || runner === 'npx') return 'npm';
  return compilerToolIcon(args ?? (partial ? [partial] : undefined));
}

function baseToolPresentation(name: string, args: unknown, state: ToolState, clock?: { startedAtMs?: number; now: number }) {
  const values = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  // Extension tools that expose a command use the same compact terminal treatment.
  const knownKind = toolKind(name);
  const kind = knownKind === 'other' && typeof values.command === 'string' ? 'command' : knownKind;
  const working = state === 'running' || state === 'pending';
  const verbs: Record<Kind, [string, string, string]> = {
    read: ['Reading', 'Read', 'Read'], search: ['Searching', 'Searched', 'Search'], list: ['Listing', 'Listed', 'Directory listing'],
    edit: ['Editing', 'Edited', 'Edit'], write: ['Writing', 'Wrote', 'Write'], command: ['Running', 'Ran', 'Command'], sleep: ['Sleeping', 'Sleep', 'Sleep'], other: ['Running', 'Called', 'Tool'],
  };
  let label = verbs[kind][working ? 0 : 1];
  if (state === 'error') label = `${verbs[kind][2]} failed`;
  if (state === 'incomplete') label = `${verbs[kind][2]} not completed`;
  const changes = Array.isArray(values.changes) ? values.changes as Array<{path?: unknown}> : [];
  const path = typeof values.path === 'string' ? values.path : typeof changes[0]?.path === 'string' ? changes[0].path : '';
  const pattern = typeof values.pattern === 'string' ? values.pattern : typeof values.query === 'string' ? values.query : '';
  const command = typeof values.command === 'string' ? values.command : '';
  const shell = ['bash', 'powershell', 'commandExecution'].includes(name);
  const producer = shell ? shellDisplayProducer(command) : command;
  const duration = kind === 'sleep' ? values.durationMs ?? values.duration_ms : kind === 'command' ? shellSleepDuration(producer) : undefined;
  const sleep = kind === 'sleep' || duration !== undefined && Number.isFinite(duration);
  if (sleep) {
    const requested = requestedSleep(duration);
    const sleepDurationMs = typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration : undefined;
    const started = clock?.startedAtMs;
    // Only a running tool with an authoritative start can count down. Do
    // not invent a new start on refresh, or mark the tool done at zero.
    const remaining = state === 'running' && sleepDurationMs !== undefined && typeof started === 'number' && Number.isFinite(started) && clock && Number.isFinite(clock.now)
      ? Math.max(0, sleepDurationMs - Math.max(0, clock.now - started)) : undefined;
    const hint = remaining === undefined ? requested : `${wholeSeconds(remaining)}s`;
    // The right-hand tool timer remains measured elapsed time, even if
    // the interruptible native sleep returned earlier than requested.
    return { kind, label: state === 'error' ? 'Sleep failed' : state === 'incomplete' ? 'Sleep not completed' : working ? requested ? 'Sleeping for' : 'Sleeping' : 'Sleep', hint, target: kind === 'command' ? command : requested, icon: 'sleep' as const, working, sleepDurationMs };
  }
  const shellRead = shell ? shellFileRead(producer) : undefined;
  const shellEdit = shell && !shellRead ? shellFileEdit(producer) : undefined;
  const fileActivity = shellRead ?? shellEdit;
  if (fileActivity) {
    const path = fileActivity.paths[0];
    const hint = fileActivity.paths.length > 1 ? `${fileActivity.paths.length} files` : path.split(/[\\/]/).at(-1) || path;
    const [active, done, base] = shellEdit ? verbs.edit : verbs.read;
    return { kind: shellEdit ? 'edit' as const : 'read' as const, label: state === 'error' ? `${base} failed` : state === 'incomplete' ? `${base} not completed` : working ? active : done,
      hint, target: fileActivity.paths.join(', '), icon: shellEdit ? 'edit' as const : 'file' as const, working, sourceCommand: command };
  }
  const inspection = shell ? shellInspection(producer, typeof values.cwd === 'string' ? values.cwd : undefined) : undefined;
  if (inspection) {
    const { kind: operation, target } = inspection;
    const labels = operation === 'status' ? ['Checking Git status', 'Checked Git status', 'Git status']
      : operation === 'diff' ? ['Viewing diff', 'Viewed diff', 'Git diff']
      : operation === 'search' ? ['Searching for', 'Searched for', 'Search'] : verbs.list;
    const icon: 'search' | 'folder' | 'git' = operation === 'search' ? 'search' : operation === 'list' ? 'folder' : 'git';
    return { kind: operation === 'search' || operation === 'list' ? operation : 'other' as const, icon, target,
      label: state === 'error' ? labels[2] + ' failed' : state === 'incomplete' ? labels[2] + ' not completed' : labels[working ? 0 : 1],
      hint: target, working, sourceCommand: command };
  }
  const target = kind === 'command' ? command : kind === 'search' ? pattern || path : kind === 'other' ? name : path;
  const basename = path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1);
  const hint = kind === 'edit' && changes.length > 1 ? `${changes.length} files` : kind === 'read' || kind === 'edit' || kind === 'write' ? basename || path : kind === 'command' ? shellCommandLabel(command) : target;
  const icon = kind === 'command' ? (isPythonCommand(producer) ? 'python' : executableToolIcon(producer) ?? 'terminal') : kind === 'search' ? 'search' : kind === 'list' ? 'folder' : kind === 'edit' || kind === 'write' ? 'edit' : kind === 'read' ? 'file' : 'tool';
  // All known executable identities survive an incomplete argument. Do not
  // guess a search term, filename, script contents or actual operation.
  const partial = shell && kind === 'command' ? partialShellExecutable(producer) : undefined;
  if (partial && icon !== 'terminal') {
    if (icon === 'search') return { kind, label: state === 'error' ? 'Search failed' : state === 'incomplete' ? 'Search not completed' : working ? 'Searching' : 'Searched', hint: '', target, icon, working } as const;
    const identities: Record<string, string> = { python:'Python', sqlite:'SQLite', git:'Git', node:'Node.js', npm:'npm', rust:'Rust', cpp:'C++', java:'Java' };
    const identity = identities[icon] ?? partial;
    return { kind, label, hint: identity, target, icon, working } as const;
  }
  return { kind, label, hint, target, icon, working } as const;
}
/** Prefer the native item lifecycle over its optional execution-only duration. */
export function executionDuration(execution: ActivityTiming | undefined): number | undefined {
  const started = execution?.startedAtMs, completed = execution?.completedAtMs;
  if (typeof started === 'number' && Number.isFinite(started) && typeof completed === 'number' && Number.isFinite(completed) && completed >= started) return completed - started;
  return execution?.durationMs;
}

/** Wall-clock span for a batch: parallel calls do not get added together. */
export function activityDuration<T extends ActivityTiming>(executions: Iterable<T | undefined>, now?: number, boundary?: { startedAtMs?: number; endedAtMs?: number }): number | undefined {
  let earliest = Infinity, latest = -Infinity, fallback: number | undefined, count = 0;
  for (const execution of executions) {
    count++;
    const started = execution?.startedAtMs, completed = execution?.completedAtMs;
    if (typeof started === 'number' && Number.isFinite(started)) earliest = Math.min(earliest, started);
    if (typeof completed === 'number' && Number.isFinite(completed)) latest = Math.max(latest, completed);
    const duration = executionDuration(execution);
    if (duration !== undefined && Number.isFinite(duration) && duration >= 0) fallback = duration;
  }
  earliest = boundary?.startedAtMs ?? earliest;
  if (now !== undefined) return earliest === Infinity ? undefined : Math.max(0, now - earliest);
  // Native terminal timestamps can be rounded to seconds. An end earlier
  // than an exact start cannot bound the group; keep an observed item end.
  if (boundary?.endedAtMs !== undefined && boundary.endedAtMs >= earliest) latest = boundary.endedAtMs;
  if (earliest !== Infinity && latest !== -Infinity && latest >= earliest) return latest - earliest;
  // A maximum/sum of several individual durations is not a reliable elapsed
  // time: the calls may have been parallel or separated by model work.
  return count === 1 && boundary?.startedAtMs === undefined && boundary?.endedAtMs === undefined ? fallback : undefined;
}

export function integrationFor(call: ToolCall, tools: Transcript['tools']) {
  return toolIntegration(tools[call.id]);
}

export function toolIntegration(execution?: ToolExecution) {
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
