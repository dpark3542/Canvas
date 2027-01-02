import { gitDiffPatches, gitStatusGroups } from './git-tool-output.ts';
import { code, type HighlightResult } from '@streamdown/code';
import { useEffect, useRef, useState, type ComponentPropsWithoutRef, type ReactNode, type Ref } from 'react';
import type { ToolExecution, Transcript } from '../shared.ts';
import { executionDuration, integrationLabel, shellCommandLabel, toolArguments, toolIntegration, toolPresentation, toolState, type ToolState, type DisplayStep } from './activity.ts';
import { formatDuration } from './duration.ts';
import { Icon } from './Icon.tsx';
import { McpServerIcon, useMcpToolTitle } from './McpServerIcon.tsx';
import { CopyButton } from './CopyButton.tsx';
import { EmbeddedImage } from './EmbeddedImage.tsx';
import { inlinePython } from './python-command.ts';
import { prettyPython } from './python-format.ts';
import { prettyJavaScript } from './javascript-format.ts';
import { prettyToolJson } from './tool-json.ts';
import { TOOL_RENDERING_ICONS, type ToolRenderingIcon, type ToolRenderingLanguage } from '../tool-rendering.ts';
import type { LoadedToolScript, ResolvedToolRendering } from '../tool-scripts.ts';
import { ToolScriptRuntime } from './tool-script-runtime.ts';
import { useSyncExternalStore } from 'react';
import { useToolRenderingRules } from './ToolRenderingScope.tsx';
import { inlineNode, shellDisplayProducer, languageForFile, numberedLines, searchGroups, splitMatchedTokens, type SearchGroup, type StyledSourcePart } from './tool-renderers.ts';
import { terminalParts } from './terminal-color.ts';
import { commandLogParts, type CommandLogKind } from './command-log.ts';
import './tool-activity.css';

export function ToolOutput({ content, mcp, rule, command, raw, steps }: { content: unknown; mcp?: boolean; rule?: ResolvedToolRendering; command?: string; raw?: boolean; steps?: DisplayStep[] }) {
  if (!Array.isArray(content)) return null;
  // A grouped result has no per-command output boundaries; highlight only
  // when every invocation has a recognized log grammar and no custom output.
  const logKind = (renderer?: ResolvedToolRendering) => !renderer?.output || renderer.output === 'auto' ? renderer?.log : undefined;
  const candidates = !raw && !mcp ? steps
    ? steps.map(step => logKind(step.presentation.rule))
    : command ? [logKind(rule)] : [] : [];
  const logKinds = candidates.every(Boolean) ? [...new Set(candidates as CommandLogKind[])] : [];
  return content.map((block, index) => {
    if (block?.type === 'text' && typeof block.text === 'string') {
      if (raw) return <pre className="tool-output" key={index}>{block.text}</pre>;
      const nativeColors = terminalParts(block.text);
      if (nativeColors) return <pre className="tool-output" key={index}>{nativeColors.map(({ text, style }, part) =>
        <span data-terminal-color key={part} style={style}>{text}</span>)}</pre>;
      const auto = rule?.output === undefined || rule.output === 'auto';
      if (!auto && rule.output === 'code' && rule.language) return <ToolCode className="tool-output" key={index} source={block.text} language={rule.language} />;
      if (!auto && rule.output !== 'text') return <div key={index}>{formattedOutput(block.text, command ?? '', rule) ?? <pre className="tool-output">{block.text}</pre>}</div>;
      const log = auto ? commandLogParts(block.text, logKinds) : undefined;
      if (log) return <pre className="tool-output" key={index}>{log.map(({ text, tone, style }, part) => tone
        ? <span key={part} data-log-tone={tone} style={style}>{text}</span> : text)}</pre>;
      const json = auto && mcp ? prettyToolJson(block.text) : undefined;
      return json !== undefined || (auto && mcp && block.json)
        ? <ToolCode className="tool-output" key={index} source={json ?? block.text} language="json" />
        : <pre className="tool-output" key={index}>{block.text}</pre>;
    }
    if (raw) return <pre className="tool-output" key={index}>{JSON.stringify(block, null, 2)}</pre>;
    if (block?.type === 'image' && /^image\/(png|jpeg|gif|webp|bmp)$/.test(block.mimeType)) return <EmbeddedImage key={index} className="message-image" src={typeof block.attachment === 'string' ? '/api/chat-attachment?name=' + encodeURIComponent(block.attachment) : `data:${block.mimeType};base64,${block.data}`} alt="Codex attachment" eager />;
    return mcp ? <ToolCode className="tool-output" key={index} source={JSON.stringify(block, null, 2)} language="json" /> : null;
  });
}

// The phase and target are one textual headline, regardless of tool kind
// or where it is displayed. The outer row's gap separates icons and
// durations, never the words in the headline.
export function ToolHeadline({ label, hint, working, title, command = false }: { label: string; hint: ReactNode; working?: boolean; title?: string; command?: boolean }) {
  const phase = label.trim();
  const target = typeof hint === 'string' ? hint.trim() : hint;
  return <span className={`tool-headline${command ? ' shell-headline' : ''}`}>
    {phase && <span className={`tool-label${working ? ' activity-shimmer' : ''}`}>{phase}{target ? ' ' : ''}</span>}
    {target && <span className={`tool-hint${command ? ' command-hint' : ''}`} title={title ?? (typeof target === 'string' ? target : undefined)}>{target}</span>}
  </span>;
}

// The work log and all its sublists share one vertical rhythm.
export function ActivityStack({ as: Stack = 'div', inset = false, className, ref, ...props }: ComponentPropsWithoutRef<'div'> & { as?: 'div' | 'section'; inset?: boolean; ref?: Ref<HTMLElement> }) {
  return <Stack {...props} ref={ref as Ref<HTMLDivElement>} className={['activity-stack', inset && 'activity-inset', className].filter(Boolean).join(' ')} />;
}

export function MotionExpand({ children, native = false }: { children: ReactNode; native?: boolean }) {
  return <div className="motion-expand" data-native={native || undefined}><div className="motion-expand-inner">{children}</div></div>;
}

type DisclosureProps = Omit<ComponentPropsWithoutRef<'details'>, 'children' | 'open' | 'onToggle'> & {
  summary: ReactNode; summaryClassName?: string; children: () => ReactNode; initialOpen?: boolean; autoOpen?: boolean; keepMounted?: boolean; onInspect?: () => void;
};
export function Disclosure({ summary, summaryClassName, children, initialOpen = false, autoOpen, keepMounted = false, onInspect, ...props }: DisclosureProps) {
  const [manual, setManual] = useState<boolean>();
  const open = manual ?? autoOpen ?? initialOpen;
  return <details {...props} open={open} data-markdown-block onToggle={event => {
    if (event.currentTarget.open === open) return;
    setManual(event.currentTarget.open);
    if (event.currentTarget.open) onInspect?.();
  }}><summary className={summaryClassName}>{summary}</summary>{(open || keepMounted) && <MotionExpand native>{children()}</MotionExpand>}</details>;
}

function FileToolIcon({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  return failed ? fallback : <img className="file-tool-icon" src={src} alt="" onError={() => setFailed(true)} />;
}
export function ToolIcon({ kind, server, customIcon, rule }: { kind: Parameters<typeof Icon>[0]['name'] | 'sleep'; server?: string; customIcon?: string; rule?: ResolvedToolRendering }) {
  const named = (TOOL_RENDERING_ICONS as readonly string[]).includes(customIcon ?? '');
  const path = customIcon?.startsWith("asset:") ?? false;
  const resolved = named ? customIcon as ToolRenderingIcon : kind;
  const fallback = server && !named ? <McpServerIcon server={server} /> : resolved === 'sleep' ? <span className="sleep-tool-icon">💤</span> : <Icon name={resolved} size={16} />;
  const src = path && rule && rule.iconVersion !== 'missing' ? '/api/tool-icon?' + new URLSearchParams({ id: rule.id, asset: customIcon!.slice(6), v: rule.iconVersion ?? '' }) : undefined;
  return <span className="tool-symbol" data-tool-icon={customIcon && !named ? 'custom' : server && !customIcon ? 'mcp' : resolved} aria-hidden="true">{path
    ? src ? <FileToolIcon key={src} src={src} fallback={fallback} /> : fallback
    : customIcon && !named ? <span className="custom-tool-icon">{customIcon}</span> : fallback}</span>;
}

function ToolCopy({ text, label }: { text: string; label: string }) {
  return <CopyButton text={text} label={label} className="tool-copy" size={14} />;
}

type FilePatch = { path: string; diff?: string; kind?: string };

function filePatches(args: unknown): FilePatch[] {
  if (!args || typeof args !== 'object' || !('changes' in args) || !Array.isArray(args.changes)) return [];
  return args.changes.flatMap(change => {
    if (!change || typeof change.path !== 'string' || !change.path) return [];
    const kind = typeof change.kind === 'string' ? change.kind : change.kind?.type;
    return [{ path: change.path, diff: typeof change.diff === 'string' ? change.diff : undefined, kind }];
  });
}
function ToolFileDiff({ patches, source }: { patches: FilePatch[]; source?: string }) {
  return <div className="tool-card-section tool-file-diffs" role="region" aria-label="File changes" data-annotation-source={source ? `${source}|output` : undefined}>
    {patches.map(({ path, diff, kind }, index) => {
      const lines = diff?.replace(/\r\n/g, '\n').match(/[^\n]*\n|[^\n]+$/g) ?? [];
      const unified = lines.some((line, row) => /^(?:@@ |diff --git )/.test(line) || (line.startsWith('--- ') && lines[row + 1]?.startsWith('+++ ')));
      let inHunk = false;
      return <section className="tool-file-diff" key={`${path}:${index}`}>
        <div className="tool-file-path">{path}{diff && <ToolCopy text={diff} label={`Copy diff for ${path}`} />}</div>
        {lines.length ? <pre className="tool-diff-lines">{lines.map((line, row) => {
          const meta = /^@@ /.test(line);
          if (meta) inHunk = true;
          const mode = !unified && kind === 'add' ? 'added' : !unified && kind === 'delete' ? 'removed'
            : inHunk && line.startsWith('+') ? 'added' : inHunk && line.startsWith('-') ? 'removed'
            : meta || /^(?:diff --git |index |--- |\+\+\+ )/.test(line) ? 'meta' : undefined;
          const marker = !unified && mode === 'added' ? '+' : !unified && mode === 'removed' ? '-' : '';
          return <span className="tool-diff-line" data-diff-line={mode} key={row}>{marker}{line}</span>;
        })}</pre> : <div className="tool-history-note">Diff not retained by Codex.</div>}
      </section>;
    })}
  </div>;
}

function useToolSyntax(source: string, language: ToolRenderingLanguage) {
  const [highlight, setHighlight] = useState<{ source: string; language: string; tokens: HighlightResult['tokens'] }>();
  useEffect(() => {
    if (source.length > 32_000 || language === 'text') return;
    let active = true;
    const ready = ({ tokens }: HighlightResult) => {
      if (active && tokens.map(line => line.map(token => token.content).join('')).join('\n') === source) setHighlight({ source, language, tokens });
    };
    try {
      const result = code.highlight({ code: source, language, themes: code.getThemes() }, ready);
      if (result) ready(result);
    } catch { /* Source text is already visible if highlighting is unavailable. */ }
    return () => { active = false; };
  }, [source, language]);
  return highlight?.source === source && highlight.language === language ? highlight.tokens : undefined;
}

function tokenColor(token: HighlightResult['tokens'][number][number]) {
  return typeof token.htmlStyle === 'object' ? token.htmlStyle.color : token.color;
}

function ToolCode({ source, language, numbers, ...props }: { source: string; language: ToolRenderingLanguage; numbers?: string[] } & ComponentPropsWithoutRef<'pre'>) {
  const tokens = useToolSyntax(source, language);
  const renderRow = (row: number) => tokens?.[row]?.map((token, index) => <span key={index} style={{ color: tokenColor(token) }}>{token.content}</span>);
  return <pre {...props} data-language={language} data-numbered-lines={numbers ? '' : undefined}><code>{numbers
    ? source.split('\n').map((line, row) => <span className="tool-source-line" data-source-line={numbers[row]} key={row}>{renderRow(row) ?? line}{row + 1 < numbers.length && '\n'}</span>)
    : tokens ? tokens.map((_, row) => <span key={row}>{row > 0 && '\n'}{renderRow(row)}</span>) : source}</code></pre>;
}

// Only the formatted input presentation changes. Raw and Copy continue to
// receive the exact native command, and incomplete scripts never reach here.
function ScriptToolCode({ source, language, ...props }: { source: string; language: 'python' | 'javascript' } & ComponentPropsWithoutRef<'pre'>) {
  const [formatted, setFormatted] = useState<{ source: string; language: string; text: string }>();
  useEffect(() => {
    let active = true;
    void (language === 'python' ? prettyPython(source) : prettyJavaScript(source)).then(text => {
      if (active) setFormatted({ source, language, text });
    });
    return () => { active = false; };
  }, [source, language]);
  return <ToolCode {...props} source={formatted?.source === source && formatted.language === language ? formatted.text : source} language={language} />;
}

function extractedScript(input: ResolvedToolRendering['input'], command: string) {
  const producer = shellDisplayProducer(command);
  return input === 'python' ? inlinePython(producer) : input === 'javascript' ? inlineNode(producer) : undefined;
}

function formattedOutput(text: string, command: string, rule: ResolvedToolRendering): ReactNode {
  if (rule.output === 'git-status') {
    const groups = gitStatusGroups(text);
    if (groups) return <div className="tool-file-diffs" role="region" aria-label="Git status">{groups.map(({ label, lines }) =>
      <section className="tool-file-diff" key={label}><div className="tool-file-path">{label}</div><pre className="tool-output">{lines.join('\n')}</pre></section>
    )}</div>;
  } else if (rule.output === 'git-diff') {
    const patches = gitDiffPatches(text);
    if (patches) return <ToolFileDiff patches={patches} />;
  } else if (rule.output === 'json') {
    const json = prettyToolJson(text);
    if (json !== undefined) return <ToolCode className="tool-output" source={json} language="json" />;
  } else if (rule.output === 'numbered-lines') {
    const parsed = numberedLines(text, command);
    if (parsed) return <ToolCode className="tool-output" source={parsed.source} numbers={parsed.numbers} language={rule.language ?? parsed.language ?? 'text'} />;
  } else if (rule.output === 'search-results') {
    const groups = searchGroups(text, command);
    if (groups) return <div className="tool-search-results">{groups.map(group =>
      <ToolSearchFile key={group.path} group={group} language={rule.language ?? languageForFile(group.path) ?? 'text'} />
    )}</div>;

  }
}

function ToolSearchFile({ group, language }: { group: SearchGroup; language: ToolRenderingLanguage }) {
  const source = group.lines.map(line => line.text).join('\n');
  const tokens = useToolSyntax(source, language);
  let sourceRow = 0;
  return <div>
    <div className="tool-search-path">{group.path}</div>
    {group.lines.map((line, row) => {
      const rowCount = line.text.split('\n').length;
      const styled: StyledSourcePart[] | undefined = tokens?.slice(sourceRow, sourceRow + rowCount).flatMap((lineTokens, index) => [
        ...(index > 0 ? [{ text: '\n' }] : []),
        ...lineTokens.map(token => ({ text: token.content, color: tokenColor(token) })),
      ]);
      sourceRow += rowCount;
      const pieces = splitMatchedTokens(line.text, styled, line.matches);
      return <pre key={row} className="tool-output tool-source-line" data-source-line={line.number ?? ''} data-language={language}><code>
        {pieces.map(({ matched, pieces }, index) => {
          const content = pieces.map(({ text, color }, j) => color ? <span key={j} style={{ color }}>{text}</span> : text);
          return matched ? <mark key={index}>{content}</mark> : <span key={index}>{content}</span>;
        })}
      </code></pre>;
    })}
  </div>;
}

function mcpOutput(details: unknown) {
  const native = (details as { type?: string; result?: { content?: unknown[]; structuredContent?: unknown }; error?: unknown } | undefined);
  if (native?.type !== 'mcpToolCall') return;
  const payload = native.result;
  if (!payload) return;
  const blocks = Array.isArray(payload.content) ? payload.content : [];
  if (payload.structuredContent === undefined) return blocks.length ? blocks : undefined;
  return [{ type: 'text', text: JSON.stringify(payload.structuredContent, null, 2), json: true }, ...blocks];
}

// One switch controls the entire tool call, not just one output renderer.
function ToolFormatSwitch({ raw, setRaw }: { raw: boolean; setRaw: (raw: boolean) => void }) {
  return <span className="tool-output-mode" role="group" aria-label="Tool format" data-selection-ignore>
    <button type="button" aria-pressed={!raw} onClick={event => { event.preventDefault(); setRaw(false); }}>Formatted</button>
    <button type="button" aria-pressed={raw} onClick={event => { event.preventDefault(); setRaw(true); }}>Raw</button>
  </span>;
}

function ShellStepTitle({ step }: { step: DisplayStep }) {
  const p = step.presentation;
  return <><ToolIcon kind={p.icon} customIcon={p.customIcon} rule={p.rule} />
    <ToolHeadline label={p.label} hint={p.hint} title={step.command} command={p.kind === 'command'} /></>;
}

// Fixed-size rounded ends and a center curve keep the brace looking the
// same for two rows or dozens; only the straight stems stretch.
function ToolGroupBrace() {
  return <span className="tool-group-brace" aria-hidden="true">
    <svg viewBox="0 0 10 6"><path d="M1 .75 C3.5 .75 5 2.5 5 6" /></svg>
    <span className="tool-group-brace-stem" />
    <svg viewBox="0 0 10 10"><path d="M5 0 C5 3.5 6.5 5 9 5 C6.5 5 5 6.5 5 10" /></svg>
    <span className="tool-group-brace-stem" />
    <svg viewBox="0 0 10 6"><path d="M5 0 C5 3.5 3.5 5.25 1 5.25" /></svg>
  </span>;
}
function ShellStepInput({ step, source }: { step: DisplayStep; source?: string }) {
  const input = step.presentation.rule?.input;
  const script = extractedScript(input, step.command);
  const props = { className: 'tool-arguments', 'data-annotation-source': source };
  if (script && (input === 'python' || input === 'javascript')) return <ScriptToolCode {...props} source={script} language={input} />;
  if (input === 'json') return <ToolCode {...props} source={JSON.stringify({ command: step.command }, null, 2)} language="json" />;
  return <pre {...props}>{step.command}</pre>;
}

function ToolDetailCard({ command, args, raw, execution, state, busy, source, edit, mcp, rule, rawMode, steps }: {
  command?: string; args: unknown; raw?: string; execution?: ToolExecution; state: ToolState; busy: boolean; source?: string; edit?: boolean; mcp?: boolean; rule?: ResolvedToolRendering;
  rawMode: boolean; steps?: DisplayStep[];
}) {
  const result = execution?.result;
  const contents = result?.content;
  const detail = result?.details;
  const patches = !rawMode && edit ? filePatches(args) : [];
  const showDiff = (!rule?.input || rule.input === 'auto') && (!rule?.output || rule.output === 'auto') && patches.some(patch => !!patch.diff);
  const renderedOutput = mcp ? mcpOutput(detail) : undefined;
  // Raw uses the retained result, including the original MCP response when
  // Canvas has it, rather than rebuilding it from the formatted content.
  const output = ((rawMode ? contents ?? renderedOutput : renderedOutput ?? contents) as
    readonly ({ type?: unknown; text?: unknown } | null)[] | undefined);
  const hasOutput = !!output?.some(block => block?.type === 'image' || (block?.type === 'text' ? !!block.text : mcp));
  const copyable = output?.flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : (rawMode || (mcp && block?.type !== 'image')) ? [JSON.stringify(block, null, 2)] : []).join('\n');
  const missingArguments = execution?.record && execution.record.arguments === undefined && args === undefined;
  const language = rule?.input === 'python' || rule?.input === 'javascript' ? rule.input : undefined;
  const script = rawMode || !language ? undefined : command ? extractedScript(language, command) : typeof args === 'string' ? args : undefined;
  const streamingArgs = raw !== undefined && !execution;
  const originalArgs = command ?? (raw || (typeof args === 'string' ? args : JSON.stringify(args, null, 2)));
  const argsText = command !== undefined ? rawMode ? command : shellCommandLabel(command)
    : rawMode ? originalArgs : streamingArgs ? raw || 'Preparing arguments…' : JSON.stringify(args, null, 2);
  const jsonInput = !rawMode && (rule?.input === 'json' || mcp && (!rule?.input || rule.input === 'auto'));
  const jsonArgs = !jsonInput || argsText === undefined ? undefined
    : command ? prettyToolJson(argsText) ?? JSON.stringify(args, null, 2)
    : streamingArgs ? prettyToolJson(argsText) : argsText;
  const argSource = source ? `${source}|arguments` : undefined;
  return <div className="tool-body tool-detail-card">
    {showDiff ? <ToolFileDiff patches={patches} source={source} /> : <>
    {!rawMode && steps ? <div className="tool-card-section">
      <div className="tool-section-label">Commands</div>
      <div className="tool-command-steps">{steps.map((step, index) => <section className="tool-command-step" key={index}>
        <div className="tool-step-title"><ShellStepTitle step={step} /></div>
        <div className="tool-card-content">
          <ShellStepInput step={step} source={argSource ? `${argSource}|${index}` : undefined} />
          <ToolCopy text={step.command} label={`Copy command ${index + 1}`} />
        </div>
      </section>)}</div>
    </div> : <div className="tool-card-section">
      <div className="tool-section-label">{script ? language === 'python' ? 'Python' : 'JavaScript' : command ? 'Command' : 'Arguments'}</div>
      {missingArguments ? <p className="tool-history-note">Arguments not retained by Codex{execution.record?.argumentsBytes ? ` (${execution.record.argumentsBytes} bytes)` : ''}.</p>
        : <div className="tool-card-content">
          {script && language ? <ScriptToolCode className="tool-arguments" data-annotation-source={argSource} title={command} source={script} language={language} />
            : jsonArgs !== undefined ? <ToolCode className="tool-arguments" data-annotation-source={argSource} source={jsonArgs} language="json" />
            : <pre className="tool-arguments" data-annotation-source={argSource} title={command}>{argsText}</pre>}
          {originalArgs && <ToolCopy text={originalArgs} label={command ? 'Copy command' : 'Copy arguments'} />}
        </div>}
    </div>}
    <div className="tool-card-section">
      <div className="tool-section-label">{!rawMode && steps ? 'Combined output' : result?.edited ? 'Edited output' : execution?.running && busy && hasOutput ? 'Live output' : 'Output'}</div>
      {hasOutput ? <div className="tool-card-content">
        <div className="tool-card-output" role="region" aria-label={command ? 'Command output' : 'Tool output'} data-annotation-source={source ? `${source}|output` : undefined}>
          <ToolOutput content={output} mcp={mcp} raw={rawMode} rule={rawMode || steps ? undefined : rule} command={command} steps={steps} />
        </div>
        {copyable && <ToolCopy text={copyable} label={command ? 'Copy command output' : 'Copy output'} />}
      </div> : <div className="tool-empty-output">
        {busy && (state === 'running' || state === 'pending') ? 'Waiting for output…' : execution?.record && !result ? 'Output not retained by Codex.' : null}
        {!result && execution?.record?.error && <pre data-annotation-source={source ? `${source}|error` : undefined}>{execution.record.error}</pre>}
      </div>}
    </div>
    </>}
  </div>;
}

/** Tick only a live sleep; derive the displayed countdown from native time. */
export const toolScriptRuntime = new ToolScriptRuntime();
export function useLiveToolPresentation(name: string, args: unknown, state: ToolState, rules: readonly LoadedToolScript[], server?: string, execution?: ToolExecution) {
  useSyncExternalStore(toolScriptRuntime.subscribe,toolScriptRuntime.snapshot);
  const [, tick] = useState(0);
  const started = execution?.startedAtMs;
  const now = Date.now();
  const presentation = toolPresentation(name, args, state, rules, server, { startedAtMs: started, now }, (script, context)=>toolScriptRuntime.lookup(script,context));
  const duration = 'sleepDurationMs' in presentation ? presentation.sleepDurationMs : undefined;
  useEffect(() => {
    if (state !== 'running' || duration === undefined || typeof started !== 'number' || !Number.isFinite(started)) return;
    const timer = setInterval(() => {
      tick(value => value + 1);
      if (Date.now() >= started + duration) clearInterval(timer);
    }, duration < 1000 ? 50 : 200);
    return () => clearInterval(timer);
  }, [state, duration, started]);
  return presentation;
}

export function ToolCallDuration({ execution, state, title }: { execution?: ToolExecution; state: ToolState; title?: string }) {
  if (state !== 'complete' && state !== 'error') return null;
  const duration = formatDuration(executionDuration(execution));
  return duration ? <span className="tool-meta" data-tool-duration title={title}>{duration}</span> : null;
}

export function ToolBlock({ id, name, args, raw, tools, busy, ancestors = [], sourceKey, activeId, showAll = false, embedded = false, onInspect }: {
  id: string; name: string; args: unknown; raw?: string; tools: Transcript['tools']; busy: boolean; ancestors?: string[];
  sourceKey?: string; activeId?: string; showAll?: boolean; embedded?: boolean; onInspect?: () => void;
}) {
  const [rawMode, setRawMode] = useState(false);
  const execution = tools[id];
  const actual = toolArguments(args, execution);
  const state = toolState(execution, busy);
  const rules = useToolRenderingRules();
  const integrationName = toolIntegration(execution);
  const presentation = useLiveToolPresentation(name, actual, state, rules, integrationName, execution);
  const children = Object.entries(tools).filter(([childId, child]) => child.parentToolCallId === id && childId !== id && !ancestors.includes(childId));
  const isActive = activeId === id || !!activeId?.startsWith(id + '/');
  const compactLive = !embedded && busy && isActive && !showAll && !ancestors.length;
  // A nested tool call is the actual latest action, not merely its root tool.
  const liveId = activeId?.startsWith(id + '/') ? activeId : id;
  const liveExecution = tools[liveId];
  const liveState = liveId === id ? state : toolState(liveExecution, busy);
  const liveServer = liveId === id ? integrationName : toolIntegration(liveExecution);
  const nestedPresentation = useLiveToolPresentation(liveExecution?.toolName ?? name, toolArguments(liveExecution?.args, liveExecution), liveState, rules, liveServer, liveId === id ? undefined : liveExecution);
  const livePresentation = liveId === id ? presentation : nestedPresentation;
  const source = sourceKey ? `${sourceKey}|tool:${id}` : undefined;
  const nativeDetail = execution?.result?.details as { type?: string; server?: string; tool?: string } | undefined;
  const operation = useMcpToolTitle(integrationName, nativeDetail?.tool ?? name);
  const liveTitle = useMcpToolTitle(liveId === id ? undefined : liveServer, liveExecution?.toolName ?? name);
  const liveHint = (livePresentation.customHeadline ? undefined : liveId === id ? operation : liveTitle) ?? livePresentation.hint;
  const command = presentation.kind === 'command' ? presentation.target || undefined : 'sourceCommand' in presentation ? presentation.sourceCommand : undefined;
  const steps = presentation.steps;
  const shownHint = integrationName && operation && !presentation.customHeadline ? <><span className="tool-name-compact">{operation.trim()}</span><span className="tool-name-full">{integrationLabel(integrationName)} · {operation.trim()}</span></> : presentation.hint;
  const hintTitle = integrationName ? name : presentation.kind === 'read' || presentation.kind === 'edit' ? presentation.target : presentation.hint;
  const duration = <ToolCallDuration execution={execution} state={state} />;
  const toggle = <ToolFormatSwitch raw={rawMode} setRaw={setRawMode} />;
  const summary = steps && !embedded ? <>
    <span className="tool-group-layout">
      <span className="tool-group-stack">{steps.map((step, index) => <span className="tool-group-row" key={index}><ShellStepTitle step={step} /></span>)}</span>
      <span className="tool-group-timing"><ToolGroupBrace />
        <ToolCallDuration execution={execution} state={state} title="Total shell call duration" />
      </span>
    </span>
    <span className="tool-group-title"><ToolIcon kind="terminal" />Shell command</span>
    <span className="tool-group-duration">{duration}</span>{toggle}
  </> : <>
    <ToolIcon kind={presentation.icon} server={integrationName} customIcon={presentation.customIcon} rule={presentation.rule} />
    <ToolHeadline label={presentation.label} hint={shownHint} working={presentation.working} title={hintTitle} command={presentation.kind === 'command'} />
    {children.length > 0 && <span className="tool-meta">{children.length} sub-tool{children.length === 1 ? '' : 's'}</span>}
    {duration}{toggle}
  </>;
  const body = () => <>
    <ToolDetailCard steps={steps} rawMode={rawMode} rule={presentation.rule} mcp={!!integrationName || nativeDetail?.type === 'mcpToolCall'} edit={presentation.kind === 'edit'} command={command} args={actual} raw={raw} execution={execution} state={state} busy={busy} source={source} />
    {children.length > 0 && <ActivityStack className="nested-tools" inset>{children.map(([childId, child]) => <ToolBlock key={childId} id={childId} name={child.toolName} args={child.args} tools={tools} busy={busy} ancestors={[...ancestors, id]} sourceKey={sourceKey} embedded />)}</ActivityStack>}
  </>;
  return <div className="tool-activity" data-annotation-source={source}>
    {compactLive ? <div className="live-tool" data-tool-id={liveId} data-tool-state={liveState}><ToolIcon kind={livePresentation.icon} server={liveServer} customIcon={livePresentation.customIcon} rule={livePresentation.rule} /><ToolHeadline label={livePresentation.label} hint={liveHint} working={livePresentation.working} command={livePresentation.kind === 'command'} /><ToolCallDuration execution={liveExecution} state={liveState} /></div> : embedded
      ? <div className="codex-nested-tool" data-tool-id={id} data-tool-state={state}><div className="activity-row">{summary}</div>{body()}</div>
      : <Disclosure className={`tool-block codex-tool-row${steps ? ' tool-block-grouped' : ''} ${state === 'error' ? 'tool-error' : ''}`} data-tool-id={id} data-tool-state={state} summaryClassName="activity-row" onInspect={() => { setRawMode(false); onInspect?.(); }} summary={summary}>{body}</Disclosure>}
  </div>;
}
