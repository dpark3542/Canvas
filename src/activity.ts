import { TOOL_RENDERING_ICONS, type ToolRenderingIcon } from '../tool-rendering.ts';
import { selectToolScript, type LoadedToolScript, type ResolvedToolRendering, type ToolScriptResolver } from '../tool-scripts.ts';
import { shellScriptFacts, shellHeadlineArguments, shellFileRead, shellFileEdit, shellInspection, shellDisplayInvocation, shellDisplayProducer, shellDisplaySteps, type ShellDisplayStep } from './tool-renderers.ts';
import { shellCommandLabel } from './shell-command.ts';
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
type SingleToolPresentation = Omit<ReturnType<typeof baseToolPresentation>['presentation'],'icon'> & { icon:ToolRenderingIcon; customIcon?: string; customHeadline?: true; rule?: ResolvedToolRendering };
export type DisplayStep = ShellDisplayStep & { presentation: SingleToolPresentation };
export type ToolPresentation = SingleToolPresentation & { steps?: DisplayStep[] };

// Split the untouched native command before any rule can rename or
// reclassify it. A compound call owns one result/timing; only its individual
// invocations have formatting rules.
export function toolPresentation(name: string, args: unknown, state: ToolState, rules: readonly LoadedToolScript[] = [], server?: string, clock?: { startedAtMs?: number; now: number }, resolve?: ToolScriptResolver): ToolPresentation {
  const values = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  const command = typeof values.command === 'string' ? values.command : undefined;
  const steps = command && !server && ['bash', 'powershell', 'commandExecution'].includes(name) ? shellDisplaySteps(command) : undefined;
  if (steps && command) {
    const working = state === 'running' || state === 'pending';
    return { kind: 'command', icon: 'terminal', working, target: command,
      label: state === 'error' ? 'Command failed' : state === 'incomplete' ? 'Command not completed' : working ? 'Running' : 'Ran',
      hint: `${steps.length} commands`, steps: steps.map(step => ({
        ...step, presentation: singleToolPresentation(name, { ...values, command: step.headlineCommand }, 'complete', rules, undefined, undefined, resolve),
      })) };
  }
  return singleToolPresentation(name, args, state, rules, server, clock, resolve);
}

function singleToolPresentation(name: string, args: unknown, state: ToolState, rules: readonly LoadedToolScript[], server?: string, clock?: { startedAtMs?: number; now: number }, resolve?: ToolScriptResolver): SingleToolPresentation {
  const { presentation, facts, command, shell } = baseToolPresentation(name, args, state, server);
  const parsed = shell ? shellHeadlineArguments(command, args) : args;
  const user = rules.filter(rule => !rule.builtin);
  const builtins = rules.filter(rule => rule.builtin);
  const rule = server
    ? selectToolScript(user, builtins, 'mcp', server + '/' + (name.startsWith(server+'.') ? name.slice(server.length+1) : name))
    : (shell && facts.executable ? selectToolScript(user, [], 'shell', facts.executable) : undefined) ??
      selectToolScript(user, [], 'native', name) ??
      (shell && facts.executable ? selectToolScript([], builtins, 'shell', facts.executable) : undefined) ??
      selectToolScript([], builtins, 'native', name);
  const result = rule && resolve?.(rule, { name, command: shellCommandLabel(shell ? shellDisplayProducer(command) : command), target: presentation.hint, phase: presentation.label, state, args: parsed, facts });
  let view: SingleToolPresentation = presentation;
  if (result && rule) {
    const { icon, headline, label, hint, ...format } = result;
    const asset = icon?.startsWith('asset:') ? icon.slice(6) : undefined;
    const validIcon = asset && !Object.hasOwn(rule.icons ?? {}, asset) ? undefined : icon;
    const named = (TOOL_RENDERING_ICONS as readonly string[]).includes(validIcon ?? '');
    const explicitHeadline = headline !== undefined || label !== undefined || hint !== undefined;
    view = { ...presentation,
      ...(headline !== undefined ? { label:'', hint:headline } : { label: label ?? presentation.label, hint: hint ?? presentation.hint }),
      ...(explicitHeadline && { customHeadline:true as const }),
      ...(rule.builtin && named ? { icon:validIcon as ToolRenderingIcon } : { customIcon:validIcon }),
      ...(!rule.builtin || format.input || format.output || format.language || format.log || asset ? {rule:{ id:rule.id, ...format, ...(facts.transformed && format.output && {output:'text' as const}), iconVersion:asset ? rule.iconVersions?.[asset] : undefined }} : {}),
    };
  }
  // Clock data is native lifecycle state, not script input; do not rerun an
  // interpreter every animation frame or accept script-supplied durations.
  if (view.icon === 'sleep' && result?.hint === facts.requestedSleep && state === 'running' && facts.sleepDurationMs !== undefined &&
      clock && typeof clock.startedAtMs === 'number' && Number.isFinite(clock.startedAtMs) && Number.isFinite(clock.now)) {
    view = { ...view, hint:`${wholeSeconds(Math.max(0, facts.sleepDurationMs - Math.max(0, clock.now - clock.startedAtMs)))}s` };
  }
  return view;
}

function baseToolPresentation(name: string, args: unknown, state: ToolState, server?:string) {
  const values = args && typeof args === 'object' ? args as Record<string, unknown> : {};
  const knownKind = server ? 'other' : toolKind(name);
  let kind:Kind = knownKind === 'other' && !server && typeof values.command === 'string' ? 'command' : knownKind;
  const working = state === 'running' || state === 'pending';
  const command = typeof values.command === 'string' ? values.command : '';
  const shell = !server && ['bash','powershell','commandExecution'].includes(name);
  const producer = shell ? shellDisplayProducer(command) : command;
  const parsedFacts = shell ? shellScriptFacts(command) : undefined;
  const changes = Array.isArray(values.changes) ? values.changes as Array<{path?: unknown}> : [];
  const path = typeof values.path === 'string' ? values.path : typeof changes[0]?.path === 'string' ? changes[0].path : '';
  const pattern = typeof values.pattern === 'string' ? values.pattern : typeof values.query === 'string' ? values.query : '';
  const duration = kind === 'sleep' ? values.durationMs ?? values.duration_ms : shell ? shellSleepDuration(producer) : undefined;
  const sleep = kind === 'sleep' || typeof duration === 'number' && Number.isFinite(duration);
  const sleepDurationMs = sleep && typeof duration === 'number' && Number.isFinite(duration) && duration >= 0 ? duration : undefined;
  const requested = requestedSleep(duration);
  const read = shell && !sleep ? shellFileRead(producer) : undefined;
  const edit = shell && !sleep && !read ? shellFileEdit(producer) : undefined;
  const inspection = shell && !sleep && !read && !edit ? shellInspection(producer, typeof values.cwd === 'string' ? values.cwd : undefined) : undefined;
  const file = read ?? edit;
  if (file) kind = read ? 'read' : 'edit';
  else if (inspection) kind = inspection.kind === 'search' || inspection.kind === 'list' ? inspection.kind : 'other';
  const verbs: Record<Kind, [string,string,string]> = {
    read:['Reading','Read','Read'], search:['Searching','Searched','Search'], list:['Listing','Listed','Directory listing'],
    edit:['Editing','Edited','Edit'],write:['Writing','Wrote','Write'],command:['Running','Ran','Command'],sleep:['Sleeping','Sleep','Sleep'],other:['Running','Called','Tool'],
  };
  const phase = state === 'error' ? verbs[kind][2]+' failed' : state === 'incomplete' ? verbs[kind][2]+' not completed' : verbs[kind][working?0:1];
  const target = file ? file.paths.join(', ') : inspection ? inspection.target : kind === 'command' ? command : kind === 'search' ? pattern || path : kind === 'sleep' ? requested : kind === 'other' ? name : path;
  const basename = (file?.paths[0] ?? path).replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || path;
  const hint = file ? file.paths.length > 1 ? `${file.paths.length} files` : basename : inspection ? target : kind === 'edit' && changes.length > 1 ? `${changes.length} files` : ['read','edit','write'].includes(kind) ? basename : kind === 'command' ? shellCommandLabel(shell ? shellDisplayInvocation(command) : command) : target;
  const facts = { ...parsedFacts, executable: parsedFacts?.executable ?? '', kind, sleep, sleepDurationMs, requestedSleep:requested, inspection:inspection?.kind };
  const icon = ({command:'terminal',read:'file',edit:'edit',write:'edit',search:'search',list:'folder',sleep:'sleep',other:'tool'} as const)[kind];
  const presentation = { kind, label:phase, hint, target, icon, working, ...(shell && kind !== 'command' && {sourceCommand:command}), ...(sleep && {sleepDurationMs}) };
  return { presentation, facts, command, shell };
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
