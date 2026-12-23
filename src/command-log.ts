import { terminalColor, type TerminalStyle } from './terminal-color.ts';
import { compilerToolIcon, shellExecutableName } from '../tool-rendering.ts';
import { shellDisplayProducer, simpleShellArgs } from './tool-renderers.ts';

export type CommandLogKind = 'cargo' | 'rustc' | 'compiler' | 'pip';
export type LogTone = 'progress' | 'success' | 'warning' | 'error' | 'note' | 'muted';
export type LogPart = { text: string; tone?: LogTone; style?: TerminalStyle };

// Only classify literal invocations of tools with recognizable log formats.
// JSON output, --help and arbitrary Python programs are not terminal logs.
export function commandLogKind(command: string): CommandLogKind | undefined {
  const args = simpleShellArgs(shellDisplayProducer(command));
  if (!args || args.some((arg, i) => /^(?:--help|--version|--message-format(?:=|$)|--error-format(?:=|$)|--format=json$|--report(?:=|$))/.test(arg) || arg === '--format' && args[i + 1] === 'json')) return;
  const app = shellExecutableName(args[0]);
  if (app === 'cargo' && /^(?:build|check|test|clippy|doc|bench|install|update|fetch|clean)$/.test(args[1] ?? '')) return 'cargo';
  if (app === 'rustc') return 'rustc';
  if (compilerToolIcon(args) === 'cpp' && !/^(?:cl|clang-cl)(?:-\d+(?:\.\d+)*)?$/.test(app)) return 'compiler';
  const pip = /^(?:pip(?:3(?:\.\d+)?)?)$/.test(app) ? args.slice(1)
    : /^(?:python(?:3(?:\.\d+)?)?|py)$/.test(app) && args[1] === '-m' && args[2] === 'pip' ? args.slice(3) : undefined;
  if (pip && /^(?:install|uninstall|download|wheel|check|show|list|freeze)$/.test(pip[0] ?? '')) return 'pip';
}

function spans(line: string, start: number, length: number, tone: LogTone): LogPart[] {
  return [
    ...(start ? [{ text: line.slice(0, start) }] : []),
    { text: line.slice(start, start + length), tone },
    ...(start + length < line.length ? [{ text: line.slice(start + length) }] : []),
  ];
}
function word(line: string, match: RegExpExecArray, tone: LogTone) {
  const value = match[1];
  return spans(line, match.index + match[0].lastIndexOf(value), value.length, tone);
}
function diagnostic(line: string): LogPart[] | undefined {
  // rustc, Clang/GCC, MSVC, and linker diagnostics. The severity has to
  // start the line or follow a conventional file/location prefix.
  const match = /^(?:[^\r\n]+?(?::\d+(?::\d+)?(?::\d+)?|\(\d+(?:,\d+)?\)|(?:ld|link|collect2|clang\+\+|g\+\+|rustc)(?:\.exe)?):\s*|\s*)(fatal error|error(?:\[E\d+\])?|warning|note|help)(?=\s*(?::|[A-Z]\d+:))/.exec(line);
  if (match) {
    const label = match[1];
    return word(line, match, label.includes('error') ? 'error' : label === 'warning' ? 'warning' : 'note');
  }
  if (/^\s*-->\s+.+:\d+:\d+/.test(line)) return [{ text: line, tone: 'muted' }];
  if (/^\s*(?:\d+\s*)?\|\s*[\^~]+(?:\s|$)/.test(line)) return [{ text: line, tone: 'note' }];
  if (/^(?:Undefined symbols for architecture |ld: (?:symbol\(s\) not found|library not found)|collect2: error:)/.test(line)) return [{ text: line, tone: 'error' }];
}

function cargo(line: string): LogPart[] | undefined {
  const item = /^\s*(Compiling|Checking|Downloading|Downloaded|Updating|Locking|Adding|Building|Documenting|Running|Installing|Installed|Fresh|Finished|Removing|Removed)\b/.exec(line);
  if (item) return word(line, item, /^(?:Finished|Installed|Downloaded|Fresh|Removed)$/.test(item[1]) ? 'success' : 'progress');
  const result = /^test result: (ok|FAILED)\b/.exec(line);
  if (result) return word(line, result, result[1] === 'ok' ? 'success' : 'error');
  const status = /^test .+ \.\.\. (ok|FAILED|ignored|measured)(?:\s|$)/.exec(line);
  if (status) return word(line, status, status[1] === 'ok' ? 'success' : status[1] === 'FAILED' ? 'error' : 'muted');
  return diagnostic(line);
}
function pip(line: string): LogPart[] | undefined {
  // pip's RichPipStreamHandler styles the entire ERROR/WARNING message;
  // ordinary INFO (including Collecting, Installing and Successfully installed) is uncolored.
  const problem = /^\s*(ERROR|WARNING|DEPRECATION)(?=[:\s])/.exec(line);
  if (problem) return [{ text: line, tone: problem[1] === 'ERROR' ? 'error' : 'warning' }];
  const notice = /^\s*\[(notice)\]/.exec(line);
  if (notice) return word(line, notice, 'note');
}

// This is a decoration of the original text, never an inferred rewrite.
// Unrecognized lines remain byte-for-byte unchanged; there is no attempt
// to identify which command produced part of a combined output.
export function commandLogParts(text: string, kinds: readonly CommandLogKind[]): LogPart[] | undefined {
  if (!kinds.length || text.length > 128_000) return;
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (lines.length > 4000) return;
  const result: LogPart[] = [];
  let colored = false;
  for (const source of lines) {
    const ending = /\r?\n$/.exec(source)?.[0] ?? '';
    const line = source.slice(0, source.length - ending.length);
    let parts: LogPart[] | undefined;
    for (const kind of kinds) {
      parts = kind === 'cargo' ? cargo(line) : kind === 'compiler' || kind === 'rustc' ? diagnostic(line) : pip(line);
      if (parts) {
        parts = parts.map(part => {
          if (!part.tone) return part;
          const rust = kind === 'cargo' || kind === 'rustc';
          const test = kind === 'cargo' && /^(?:test |test result: )/.test(line);
          // Upstream defaults: Cargo status green, libtest status green/red/yellow;
          // GCC/Clang red, magenta, cyan and green caret; pip red/yellow and blue notice.
          // Rust diagnostics use red/yellow, cyan source gutters, green suggestions.
          const tone = part.tone;
          let color: number | undefined;
          if (kind === 'pip') color = tone === 'error' ? 1 : tone === 'warning' ? 3 : 4;
          else if (tone === 'error') color = 1;
          else if (tone === 'warning') color = rust ? 3 : 5;
          else if (tone === 'success' || tone === 'progress') color = 2;
          else if (tone === 'muted') color = test ? 3 : rust ? 4 : undefined;
          else if (tone === 'note') color = /^\s*(?:\d+\s*)?\|/.test(line) ? 2 : 6;
          return { ...part, style: { color: color === undefined ? undefined : terminalColor(color), ...(kind !== 'pip' && !test ? { fontWeight: 700 as const } : {}) } };
        });
        break;
      }
    }
    if (parts) { result.push(...parts); if (ending) result.push({ text: ending }); colored = true; }
    else result.push({ text: source });
  }
  return colored ? result : undefined;
}
