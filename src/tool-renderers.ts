import { compilerLanguage, shellExecutableName, type ToolRenderingLanguage } from '../tool-rendering.ts';
import { literalSingleQuotedWord, shellCommandIdentityLabel, shellCommandLabel } from './shell-command.ts';
import { inlinePython, isPythonCommand } from './python-command.ts';
import { sedPrintOperands } from './sed-command.ts';

const limit = 32_000;
const lineLimit = 800;

// One simple-argv scanner serves both complete argument parsing and partial
// executable identity. The latter retains only *complete* words before an
// unfinished quote; never promote a partial word to a known executable.
function scanSimpleShellArgs(body: string, literalOnly = false): { args: string[]; partial: boolean } | undefined {
  if (body.length > limit) return;
  const args: string[] = [];
  const part = /"([^"]*)"|'([^']*)'|([^\s"'|&;<>()]+)/gy;
  let cursor = 0;
  while (cursor < body.length) {
    while (/[ \t]/.test(body[cursor] ?? '')) cursor++;
    if (cursor === body.length) break;
    let word = '';
    do {
      part.lastIndex = cursor;
      const match = part.exec(body);
      if (!match) {
        // A quote that reaches the end of a retained preview is different
        // from an unsupported operator, pipeline or expansion.
        if ((body[cursor] === '"' || body[cursor] === "'") &&
            !body.slice(cursor + 1).includes(body[cursor]) && args.length) return { args, partial: true };
        return;
      }
      // Read classification needs literal argv, not just an executable label.
      // Single quotes protect regex anchors and metacharacters; unquoted or
      // double-quoted expansions are not known sed programs.
      if (literalOnly && (match[1] !== undefined && /[$`\\]/.test(match[1]) ||
          match[3] !== undefined && /[$`\\*?\[\]{}~#]/.test(match[3]))) return;
      word += match[1] ?? match[2] ?? match[3];
      cursor = part.lastIndex;
    } while (cursor < body.length && !/[ \t]/.test(body[cursor]));
    args.push(word);
  }
  return args.length ? { args, partial: false } : undefined;
}
export function simpleShellArgs(command: string, literalOnly = false) {
  const parsed = scanSimpleShellArgs(shellCommandLabel(command).replace(/^&[ \t]+/, ''), literalOnly);
  return parsed && !parsed.partial ? parsed.args : undefined;
}
/** Only identity can use an incomplete launcher/quoted argument. All exact
 * argv, source extraction, output parser and grouping decisions stay strict. */
export function partialShellExecutable(command: string): string | undefined {
  const complete = shellCommandLabel(command), prefix = shellCommandIdentityLabel(command);
  const parsed = scanSimpleShellArgs(prefix.replace(/^&[ \t]+/, ''));
  if (!parsed || !(parsed.partial || complete !== prefix)) return;
  // At least one delimiter must establish that the executable name ended.
  if (parsed.args.length === 1 && !/\s/.test(prefix)) return;
  return shellExecutableName(parsed.args[0]);
}
const executable = shellExecutableName;
function fileInspectionArgs(command: string) {
  const args = simpleShellArgs(command);
  return executable(args?.[0] ?? '') === 'sed' ? simpleShellArgs(command, true) : args;
}
/** Native SQLite CLI identity is independent of SQL source or redirection. */
export function isSqliteCommand(command: string) {
  const prefix = shellCommandIdentityLabel(command).replace(/^&[ \t]+/, '');
  const argv = simpleShellArgs(command);
  return /^sqlite3?$/.test(executable(argv?.[0] ?? partialShellExecutable(command) ?? '')) ||
    /^(?:"(?:[^"\n]+[\\/])?sqlite3?(?:\.exe)?"|'(?:[^'\n]+[\\/])?sqlite3?(?:\.exe)?'|(?:[^\s"'|;&<>]+[\\/])?sqlite3?(?:\.exe)?)(?=$|[\s<>])/i.test(prefix) && /<<-?[ \t]*['"]?[A-Za-z_][\w-]*/.test(prefix);
}
function sqliteDatabase(argv: readonly string[] | undefined) {
  if (!argv) return;
  // Do not guess the database from a SQL statement or an unknown option.
  let i = 1;
  while (/^--?(?:readonly|header|noheader|column|json|csv|batch|line|list|bail|echo|box|table|markdown|tabs|quote)$/.test(argv[i] ?? '')) i++;
  if (argv[i] === '--') i++;
  const path = argv[i];
  if (path && (/\.(?:sqlite3?|db|db3)$/i.test(path) && literalPath(path) || path === ':memory:')) return path;
}

// Merging stderr into stdout is common with compiler/test commands. Unlike
// a file redirect, this does not add another source or sink to the pipe.
const stderrMergeAt = (body: string, i: number) => body.startsWith('2>&1', i) &&
  (i === 0 || /[ \t]/.test(body[i - 1])) && (i + 4 === body.length || /[ \t|;]/.test(body[i + 4]));
// Split only simple, literal pipelines. Never treat compound shell syntax
// or a pipe in a quote or comment as a boundary.
function pipeStages(body: string) {
  if (!body || body.length > limit) return;
  const stages: string[] = [];
  let quote = '', start = 0, merged = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== "'" && (ch === '`' || ch === '$' || (ch === '\\' && /[ "'|&;<>#()]/.test(body[i + 1] ?? '')))) return;
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (i === 0 && ch === '&' && /[ \t]/.test(body[1] ?? '')) continue; // PowerShell call operator
    if (ch === '\r' || ch === '\n') return;
    if (!stages.length && stderrMergeAt(body, i)) { merged = true; i += 3; continue; }
    if ('#&;<>()'.includes(ch)) return;
    if (ch === '|') {
      if (stages.length >= 8) return;
      stages.push(body.slice(start, i).trim());
      if (body[i + 1] === '&') { merged = true; i++; }
      start = i + 1;
    }
  }
  if (quote) return;
  stages.push(body.slice(start).trim());
  if (stages.length > 1 && stages.every(Boolean)) return { stages, merged };
}
function stdinOnlyPreviewFilter(args: string[] | undefined) {
  if (!args) return false;
  const [binary, ...options] = args;
  const app = executable(binary);
  if (app === 'head' || app === 'tail') {
    if (options.at(-1) === '-') { options.pop(); if (options.at(-1) === '--') options.pop(); }
    return !options.length || options.length === 1 && /^(-\d+|-[nc][+-]?\d+|--(?:lines|bytes)=[+-]?\d+)$/.test(options[0]) ||
      options.length === 2 && ['-n', '-c', '--lines', '--bytes'].includes(options[0]) && /^[+-]?\d+$/.test(options[1]);
  }
  if (app === 'sed') {
    const operands = sedPrintOperands(options);
    if (!operands) return false;
    const files = operands[0] === '--' ? operands.slice(1) : operands;
    return !files.length || files.length === 1 && files[0] === '-';
  }
  if (app === 'select-object') return options.length === 2 && /^-(?:First|Last)$/i.test(options[0]) && /^\d+$/.test(options[1]);
  // These are literal stdin-only, line-preserving transforms. Do not
  // accept options that change output shape, read a second file, or write.
  if (app === 'cat') return options.length === 0 || options.length === 1 && options[0] === '-';
  if (app === 'sort' || app === 'uniq') {
    if (options.at(-1) === '-') options.pop();
    return options.every(option => app === 'sort' ? /^-(?:[rfnu]+)$/.test(option) || /^--(?:reverse|ignore-case|numeric-sort|unique)$/.test(option)
      : /^-(?:[udi]+)$/.test(option) || /^--(?:unique|repeated|ignore-case)$/.test(option));
  }
  return false;
}
function limitedCommand(command: string) {
  const pipeline = pipeStages(shellCommandLabel(command));
  if (!pipeline) return;
  const [producer, ...filters] = pipeline.stages;
  const headline = producer.replace(/[ \t]+2>&1$/, '');
  const args = simpleShellArgs(headline);
  const filterArgs = filters.map(fileInspectionArgs);
  if (args && validProducer(args[0]) && filterArgs.every(stdinOnlyPreviewFilter)) return {
    args, headline,
    // Sorting/deduplication can invalidate the structure of a patch,
    // numbered source, JSON, etc. Keep its exact output in that case.
    transformed: pipeline.merged || filterArgs.some(tokens => ['sort', 'uniq'].includes(executable(tokens?.[0] ?? '') ?? '')),
  };
}
// A timing prefix is display-transparent, just like a literal preview pipe.
// A simple sudo prefix also preserves the underlying executable identity.
// Only recognize a single known invocation; never flatten a compound timed
// expression or guess the meaning of options that can redirect its output.
function wrappedCommand(command: string): string | undefined {
  const label = shellCommandLabel(command);
  const body = label === command.trim() ? command.trimStart() : label;
  const inner = /^(?:time[ \t]+(?:-p[ \t]+)?|(?:\/usr\/bin\/time|\/bin\/time)[ \t]+(?:(?:-p|--portability|-v|--verbose)[ \t]+)?|(?:sudo|\/usr\/bin\/sudo)[ \t]+(?:-n[ \t]+)?(?:--[ \t]+)?)([\s\S]+)$/.exec(body)?.[1];
  if (!inner) return;
  const args = simpleShellArgs(inner) ?? limitedCommand(inner)?.args;
  if (args && !args[0].startsWith('-') && validProducer(args[0]) || inlinePython(inner) !== undefined || inlineNode(inner) !== undefined) return inner;
}
// Only presentation uses the producer; native input and output remain intact.
export const shellDisplayInvocation = (command: string) => {
  let producer = command;
  for (let i = 0; i < 4; i++) {
    const inner = wrappedCommand(producer);
    if (!inner) break;
    producer = inner;
  }
  return producer;
};
export const shellDisplayProducer = (command: string) => {
  const producer = shellDisplayInvocation(command);
  return limitedCommand(producer)?.headline ?? producer;
};
const inspectionArgs = (command: string) => simpleShellArgs(command) ?? limitedCommand(command)?.args;
const literalPath = (path: string) => !!path && path !== '-' && !path.endsWith('\\') && !/^[-~]/.test(path) && !/[$`*?\[\]{}#|&;<>()\r\n]/.test(path);
const outputPath = (path: string) => literalPath(path) && !/^(?:\/dev\/|\/proc\/|\/sys\/|\.\/?$|\.\.\/?$|(?:nul|con|prn|aux)(?:\.|$))/i.test(path);
/** Conservative display-only recognition of literal file reads. A command
 * with unknown options, substitutions, edits, or unrelated stages remains
 * a shell call. Never interpret a shell expression as an executable action. */
export function shellFileRead(command: string): { executable?: string; paths: string[]; compound?: true } | undefined {
  const stages = shellSequence(shellCommandLabel(command));
  if (!stages?.length) return;
  const reads = stages.map(stage => singleShellFileRead(stage.command));
  const first = reads[0];
  if (!first || reads.some(read => !read)) return;
  if (reads.length === 1) return first;
  return {
    compound: true,
    executable: reads.every(read => read?.executable === first.executable) ? first.executable : undefined,
    paths: [...new Set(reads.flatMap(read => read?.paths ?? []))],
  };
}

type HereDocument = { delimiter: string; stripTabs: boolean; quoted: boolean; fd?: string; start: number; end: number };
type SequenceStage = { command: string; heredocHead?: string; heredocSource?: string };

// Read a literal delimiter word (including adjacent quoted fragments). The
// delimiter undergoes quote removal, not expansion. Unsupported escapes or
// operators are left to the shell, never guessed by the display parser.
function hereDocumentAt(body: string, start: number, stageStart: number): HereDocument | undefined {
  const operator = /^<<(-?)[ \t]*/.exec(body.slice(start));
  if (!operator) return;
  let end = start + operator[0].length, delimiter = '', quoted = false;
  const part = /'([^'\r\n]*)'|"([^"\\\r\n]*)"|([\w.+:/-]+)|\\([\w.+:/-])/gy;
  while (end < body.length) {
    part.lastIndex = end;
    const match = part.exec(body);
    if (!match) break;
    quoted ||= match[3] === undefined;
    delimiter += match[1] ?? match[2] ?? match[3] ?? match[4];
    end = part.lastIndex;
  }
  if (!delimiter || !/[ \t\r\n;&|<>]/.test(body[end] ?? '\n')) return;
  // An adjacent numeric fd is part of the redirection, not argv.
  const preceding = /(?:^|[ \t])(\d+)$/.exec(body.slice(stageStart, start));
  return { delimiter, stripTabs: operator[1] === '-', quoted, fd: preceding?.[1], start: preceding ? start - preceding[1].length : start, end };
}

function hereDocumentEnd(body: string, start: number, doc: HereDocument): number | undefined {
  for (let cursor = start; cursor < body.length;) {
    const newline = body.indexOf('\n', cursor);
    const end = newline < 0 ? body.length : newline;
    const line = body.slice(cursor, end).replace(/\r$/, '');
    if ((doc.stripTabs ? line.replace(/^\t+/, '') : line) === doc.delimiter) return end;
    // An unquoted backslash-newline can join physical lines before the
    // shell recognizes the delimiter. Decline rather than split falsely.
    if (!doc.quoted && /(?:^|[^\\])(?:\\\\)*\\$/.test(line)) return;
    if (newline < 0) return;
    cursor = newline + 1;
  }
}

// A display-only scanner. For grouped rows, decline shell syntax whose
// apparent line boundaries can differ from the actual invocation boundaries.
function shellSequence(body: string, strict = false) {
  if (!body || body.length > limit) return;
  const stages: SequenceStage[] = [];
  const pending: HereDocument[] = [];
  let quote = '', start = 0, otherRedirect = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== "'" && ch === '\\' && /[\r\n"';&|]/.test(body[i + 1] ?? '')) return;
    if (strict && quote !== "'" && (ch === '`' || ch === '$')) return;
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (strict && stderrMergeAt(body, i)) { i += 3; continue; }
    if (strict && body.startsWith('<<', i)) {
      const doc = hereDocumentAt(body, i, start);
      if (!doc || doc.start < start || pending.length >= 64) return;
      pending.push(doc);
      i = doc.end - 1;
      continue;
    }
    // A literal heredoc file write already has its own conservative
    // recognizer. Keep other redirections out of grouped commands.
    if (strict && ch === '>') { otherRedirect = true; continue; }
    if (strict && /[#^<>(){}]/.test(ch)) return;
    if (strict && ch === '\\' && /\s/.test(body[i + 1] ?? '')) return;
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '\r' && body[i + 1] !== '\n') return;
    const conditional = ch === '&' && body[i + 1] === '&';
    if (!conditional && ch !== ';' && ch !== '\n' && ch !== '\r') continue;
    const stage = body.slice(start, i).trim();
    if (!stage || stages.length >= 64) return;
    if (pending.length) {
      // A compound header could assign bodies to different invocations;
      // only group contiguous commands with all heredocs on this header.
      if (conditional || ch === ';') return;
      let head = '', cursor = start;
      for (const doc of pending) {
        if (doc.start < cursor) return;
        head += body.slice(cursor, doc.start) + ' ';
        cursor = doc.end;
      }
      head = (head + body.slice(cursor, i)).trim();
      let end = ch === '\r' ? i + 1 : i;
      let heredocSource: string | undefined;
      for (const doc of pending) {
        const begin = end + 1;
        const closing = hereDocumentEnd(body, end + 1, doc);
        if (closing === undefined) return;
        if (pending.length === 1 && !otherRedirect && (doc.fd === undefined || doc.fd === '0')) {
          const markerStart = body.lastIndexOf('\n', closing - 1) + 1;
          let source = body.slice(begin, markerStart).replace(/\r?\n$/, '').replace(/\r\n/g, '\n');
          if (doc.stripTabs) source = source.replace(/^\t+/gm, '');
          if (doc.quoted || !/[$`\\]/.test(source)) heredocSource = source;
        }
        end = closing;
      }
      const command = body.slice(start, end).replace(/\r$/, '');
      if (otherRedirect && !shellFileEdit(command)) return;
      stages.push({ command, heredocHead: head, heredocSource });
      pending.length = 0;
      i = end;
    } else {
      if (otherRedirect) return;
      stages.push({ command: stage });
    }
    otherRedirect = false;
    if (conditional) i++;
    // Newline after a chain operator or a blank line between reads is
    // not a separate invocation. Leave any other operator for validation.
    while (/\s/.test(body[i + 1] ?? '')) i++;
    start = i + 1;
    if (conditional && start === body.length) return;
  }
  if (quote || pending.length || otherRedirect) return;
  if (start < body.length) stages.push({ command: body.slice(start).trim() });
  return stages;
}

const validProducer = (name: string) => /^[\w.+:-]+$/.test(name.split(/[\\/]/).at(-1) ?? '') &&
  !/[$`|;&<>\r\n]/.test(name) && !/^(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|select|function|time|coproc|end|foreach|switch|begin|try|catch|finally)$/i.test(name);
export type ShellDisplayStep = { command: string; headlineCommand: string };

// Extract literal Node source, never executing JavaScript or expanding shell
// expressions. A complete stdin heredoc uses the same generic boundaries as
// the command grouper; file invocations and ambiguous arguments remain raw.
export function inlineNode(command: string): string | undefined {
  const body = shellCommandLabel(command);
  const binary = /^(?:&[ \t]+)?(?:"([^"]+)"|'([^']+)'|([^\s"'|;&<>]+))(?=$|[ \t<])/.exec(body);
  if (!binary || !/^(?:node|nodejs)$/.test(executable(binary[1] ?? binary[2] ?? binary[3]))) return;
  const stages = shellSequence(body === command.trim() ? command.trimStart() : body, true);
  if (stages?.length === 1 && stages[0].heredocSource !== undefined) {
    const args = simpleShellArgs(stages[0].heredocHead ?? '', true);
    if (args && /^(?:node|nodejs)$/.test(executable(args[0])) &&
        /^(?:--input-type=(?:module|commonjs)[ \t]*)?(?:-)?$/.test(args.slice(1).join(' '))) return stages[0].heredocSource || undefined;
  }
  const launcher = /^(?:&[ \t]+)?(?:"([^"]+)"|'([^']+)'|([^\s"'|;&<>]+))[ \t]+(?:--input-type=(?:module|commonjs)[ \t]+)?(?:-e|-p|--eval|--print)(?:[ \t]+|=)([\s\S]+)$/.exec(body);
  if (!launcher || !/^(?:node|nodejs)$/.test(executable(launcher[1] ?? launcher[2] ?? launcher[3]))) return;
  const argument = launcher[4];
  const literal = literalSingleQuotedWord(argument);
  if (literal !== undefined) return literal || undefined;
  const doubleQuoted = /^"((?:[^"\\$`]|\\[^\r])*)"$/.exec(argument);
  if (doubleQuoted) return doubleQuoted[1].replace(/\\(["\\$`\n])/g, (_, char) => char === '\n' ? '' : char) || undefined;
}

export function shellDisplaySteps(command: string): ShellDisplayStep[] | undefined {
  const label = shellCommandLabel(command);
  // Do not trim spaces off a raw closing delimiter: they are significant.
  const stages = shellSequence(label === command.trim() ? command.trimStart() : label, true);
  if (!stages || stages.length < 2) return;
  const steps: ShellDisplayStep[] = [];
  for (const { command: stage, heredocHead } of stages) {
    if (heredocHead !== undefined) {
      if (shellFileEdit(stage)) {
        steps.push({ command: stage, headlineCommand: stage });
        continue;
      }
      const args = simpleShellArgs(heredocHead);
      const limited = !args ? limitedCommand(heredocHead) : undefined;
      if (!validProducer((args ?? limited?.args)?.[0] ?? '') && !wrappedCommand(stage)) return;
      // Source extraction remains independent of generic shell grouping.
      steps.push({ command: stage, headlineCommand: inlinePython(stage) !== undefined || inlineNode(stage) !== undefined || wrappedCommand(stage) ? stage : limited?.headline ?? heredocHead });
      continue;
    }
    if (singleShellFileRead(stage)) {
      steps.push({ command: stage, headlineCommand: stage });
      continue;
    }
    const args = simpleShellArgs(stage);
    if (args && validProducer(args[0])) {
      steps.push({ command: stage, headlineCommand: stage });
      continue;
    }
    // A fully known inline Python argument can span lines. Its internal
    // newlines belong to the Python source, not separate shell invocations.
    if (inlinePython(stage) !== undefined || inlineNode(stage) !== undefined || wrappedCommand(stage)) {
      steps.push({ command: stage, headlineCommand: stage });
      continue;
    }
    // A known stdin limiter stays inside the same row as its producer.
    const limited = limitedCommand(stage);
    if (!limited || !validProducer(limited.args[0])) return;
    steps.push({ command: stage, headlineCommand: limited.headline });
  }
  return steps;
}

function singleShellFileRead(body: string): { executable: string; paths: string[] } | undefined {
  const segments: string[] = [];
  let quote = '', start = 0;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) { if (ch === quote) quote = ''; continue; }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if ('&;<>()'.includes(ch)) return;
    if (ch === '|') { segments.push(body.slice(start, i).trim()); start = i + 1; }
  }
  if (quote) return;
  segments.push(body.slice(start).trim());
  if (segments.length > 3 || segments.some(segment => !segment)) return;
  const commands = segments.map(fileInspectionArgs);
  if (commands.some(args => !args?.length)) return;
  const headTail = (args: string[]) => {
    if (args[0] === '-n' || args[0] === '--lines') return /^\d+$/.test(args[1] ?? '') ? args.slice(2) : undefined;
    if (/^(?:-n?\d+|--lines=\d+)$/.test(args[0] ?? '')) return args.slice(1);
    return args;
  };
  const [first, ...rest] = commands as string[][];
  const app = executable(first[0]);
  let files: string[] | undefined;
  const args = first.slice(1);
  if (app === 'cat') {
    let i = 0;
    while (/^-(?:[AbEnstTv]+|-number|-number-nonblank|-show-all|-show-ends|-show-tabs)$/.test(args[i] ?? '')) i++;
    files = args.slice(i);
  } else if (app === 'nl') {
    let i = 0;
    while (i < args.length) {
      const opt = args[i];
      if (/^-(?:[bhf][atn]|[wilv]\d+|n(?:ln|rn|rz))$/.test(opt) || /^--(?:body-numbering|header-numbering|footer-numbering)=[atn]$/.test(opt)) { i++; continue; }
      if (/^-(?:b|h|f|w|i|l|v|n|s|d)$/.test(opt) && args[i+1] !== undefined && !/[$`]/.test(args[i+1])) { i += 2; continue; }
      break;
    }
    files = args.slice(i);
  } else if (app === 'sed') files = sedPrintOperands(args);
  else if (app === 'head' || app === 'tail') files = headTail(args);
  else if (app === 'get-content') {
    let i = 0;
    if (/^-(?:LiteralPath|Path)$/i.test(args[i] ?? '')) i++;
    const path = args[i++];
    while (i < args.length && /^-(?:TotalCount|Tail|Head|First|Last)$/i.test(args[i]) && /^\d+$/.test(args[i+1] ?? '')) i += 2;
    if (i !== args.length) return;
    files = path ? [path] : undefined;
  }
  if (!app || !files) return;
  if (files[0] === '--') files = files.slice(1);
  if (!files.length || !files.every(literalPath)) return;
  // Common slices of a read are still reads (nl file | sed -n '1,80p').
  if (!rest.every(stdinOnlyPreviewFilter)) return;
  return { executable: app, paths: files };
}

// Only recognize simple, explicit writes. This is presentation metadata,
// not shell interpretation; the original invocation and its result survive.
export function shellFileEdit(command: string): { executable: string; paths: string[] } | undefined {
  const body = shellCommandLabel(command);
  if (!body || body.length > limit) return;
  // Literal here-documents that are redirected into exactly one file.
  // Quoted delimiters keep the body literal and the closing line must end
  // the command; anything after it is not a single recognized edit.
  const firstLine = body.split(/\r?\n/, 1)[0];
  const heredoc = /^cat\s+(?:>(>)?\s*(.+?)\s+<<-?\s*(['"])([A-Za-z_][\w-]*)\3|<<-?\s*(['"])([A-Za-z_][\w-]*)\5\s+>(>)?\s*(.+))$/.exec(firstLine);
  if (heredoc) {
    const marker = heredoc[4] ?? heredoc[6];
    const path = simpleShellArgs((heredoc[2] ?? heredoc[8]).trim());
    const lines = body.split(/\r?\n/);
    const closing = lines.findIndex((line, index) => index > 0 && line === marker);
    if (path?.length === 1 && outputPath(path[0]) && closing > 0 && lines.slice(closing + 1).every(line => !line.trim())) return { executable: 'cat', paths: path };
    return;
  }
  if (/[\r\n]/.test(body)) return;
  // Parse at most one output redirect and one pipeline delimiter, outside
  // quoted strings. Other shell operations must keep the shell headline.
  let quote = '', redirect = -1, redirectLength = 0, pipe = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if ('&;<()'.includes(c)) return;
    if (c === '|') { if (pipe >= 0) return; pipe = i; }
    if (c === '>') {
      if (redirect >= 0 || i > 0 && /[0-9]/.test(body[i-1])) return;
      redirect = i; redirectLength = body[i+1] === '>' ? 2 : 1;
      i += redirectLength - 1;
    }
  }
  if (quote) return;
  const parse = (value: string) => simpleShellArgs(value.trim());
  const validPaths = (paths: string[] | undefined) => paths?.length && paths.every(outputPath);
  if (redirect >= 0) {
    if (pipe >= 0) return;
    const left = parse(body.slice(0, redirect)), paths = parse(body.slice(redirect + redirectLength));
    const app = left && executable(left[0]);
    if (left && app && ['cat', 'echo', 'printf'].includes(app) && paths?.length === 1 && validPaths(paths) && left.slice(1).every(arg => !/[$`]/.test(arg))) return { executable: app, paths };
    return;
  }
  if (pipe >= 0) {
    const left = parse(body.slice(0, pipe)), right = parse(body.slice(pipe+1));
    const app = left && executable(left[0]);
    if (!left || !app || !right || executable(right[0]) !== 'tee' || !['cat', 'echo', 'printf'].includes(app) || left.slice(1).some(arg => /[$`]/.test(arg))) return;
    const paths = right.slice(1).filter((arg, i) => !(i === 0 && ['-a', '--append'].includes(arg)));
    if (validPaths(paths)) return { executable: 'tee', paths };
    return;
  }
  const tokens = parse(body);
  if (!tokens) return;
  const app = executable(tokens[0]), args = tokens.slice(1);
  if (app === 'sed' || app === 'perl') {
    let inPlace = false, script: string | undefined, i = 0;
    while (i < args.length) {
      const opt = args[i];
      if (/^(?:-i(?:[.][\w-]+)?|--in-place(?:=[.][\w-]+)?)$/.test(opt) || app === 'perl' && /^-(?:pi|ip)(?:\.[\w-]+)?$/.test(opt)) {
        inPlace = true; i++; if (args[i] === '') i++; // BSD sed -i ''
        continue;
      }
      if (app === 'perl' && /^-(?:p|n|pne|pie|pi|ip|ne|pe)$/.test(opt)) {
        if (opt.includes('i')) inPlace = true;
        i++; if (opt.endsWith('e')) { script = args[i++]; break; }
        continue;
      }
      if (app === 'sed' && /^-(?:E|r|n)$/.test(opt)) { i++; continue; }
      if (opt === '-e' || opt === '--expression') { script = args[i+1]; i += 2; break; }
      if (opt.startsWith('-')) return;
      script = opt; i++; break;
    }
    if (!inPlace || !script || /\$\(|`|\(\?\??\{/.test(script)) return;
    // Accept common substitution and delete expressions; arbitrary scripts
    // can have additional side effects and should stay visible as shell.
    const delimiter = script[1];
    const substitution = script[0] === 's' && delimiter && '/#|:@%'.includes(delimiter) && (() => {
      let endings = 0;
      for (let j = 2; j < script.length; j++) {
        if (script[j] === '\\') { j++; continue; }
        if (script[j] === delimiter && ++endings === 2) return /^[gimsxIp0-9]*$/.test(script.slice(j+1));
      }
      return false;
    })();
    const deletion = app === 'sed' && /^(?:\d+(?:,\d+)?|\/[^/]+\/)d$/.test(script);
    if (!substitution && !deletion) return;
    if (args[i] === '--') i++;
    const paths = args.slice(i);
    if (validPaths(paths)) return { executable: app, paths };
  } else if (app && ['set-content','add-content','out-file','tee-object'].includes(app)) {
    let path: string | undefined, hasValue = false;
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (/^-(?:LiteralPath|Path|FilePath)$/i.test(arg) && path === undefined) path = args[++i];
      else if (/^-(?:Value|InputObject)$/i.test(arg) && !hasValue && args[i+1] !== undefined && !/[$`]/.test(args[i+1])) { hasValue = true; i++; }
      else if (/^-(?:NoNewline|Append|Force)$/i.test(arg)) continue;
      else if (/^-Encoding$/i.test(arg) && /^[\w-]+$/.test(args[i+1] ?? '')) i++;
      else if (!path && outputPath(arg)) path = arg;
      else if (!hasValue && !arg.startsWith('-') && !/[$`]/.test(arg)) hasValue = true;
      else return;
    }
    if (path && outputPath(path) && hasValue) return { executable: app, paths: [path] };
  }
}

export function gitInspection(args: readonly string[] | undefined) {
  if (!args || executable(args[0]) !== 'git') return;
  let i = 1;
  while (i < args.length) {
    if (args[i] === '-C' && literalPath(args[i + 1] ?? '')) { i += 2; continue; }
    if (args[i] === '--no-pager' || args[i] === '-P') { i++; continue; }
    break;
  }
  const subcommand = args[i];
  if ((subcommand === 'status' || subcommand === 'diff') && !args.slice(i + 1).some(arg => /^(?:-h|--help|--version)$/.test(arg))) return subcommand;
}

// Search for executables or file names, not their contents. Keep output raw:
// unlike grep, these tools do not have a common match/line format.
function lookupSearch(args: readonly string[] | undefined): string | undefined {
  if (!args) return;
  const [binary, ...operands] = args;
  const app = executable(binary);
  const value = (term: string | undefined) => !!term && !term.startsWith('-') && !/[\r\n]/.test(term);
  const targets = (options?: RegExp, from = 0) => {
    let i = from;
    while (options?.test(operands[i] ?? '')) i++;
    if (operands[i] === '--') i++;
    const terms = operands.slice(i);
    return terms.length && terms.every(value) ? terms.join(', ') : undefined;
  };
  if (app === 'which') return targets(/^(?:-a|--all)$/);
  if (app === 'whereis') return targets(/^-[bmsu]+$/);
  if (app === 'where' && /\.exe$/i.test(binary)) {
    let i = 0;
    while (/^\/(?:q|f|t)$/i.test(operands[i] ?? '')) i++;
    if (/^\/r$/i.test(operands[i] ?? '') && value(operands[i + 1])) i += 2;
    const terms = operands.slice(i);
    return terms.length && terms.every(term => value(term) && !term.startsWith('/')) ? terms.join(', ') : undefined;
  }
  if (app === 'command' && /^-[vV]$/.test(operands[0] ?? '')) return targets(undefined, 1);
  if (app === 'type' && /^-[aPpt]+$/.test(operands[0] ?? '')) return targets(/^-[aPpt]+$/);
  if (app === 'get-command') return targets(/^-name$/i);
  if (app === 'xcrun') {
    let i = 0, sdk: string | undefined;
    while (/^(?:--?sdk|--?toolchain)$/.test(operands[i] ?? '')) {
      if (!value(operands[i + 1])) return;
      if (/sdk$/.test(operands[i])) sdk = operands[i + 1];
      i += 2;
    }
    if (/^(?:--find|-f)$/.test(operands[i] ?? '') && i + 2 === operands.length && value(operands[i + 1])) return operands[i + 1];
    if (/^--show-sdk-(?:path|version)$/.test(operands[i] ?? '') && i + 1 === operands.length) return `${sdk ?? 'SDK'} ${operands[i].endsWith('path') ? 'path' : 'version'}`;
    return;
  }
  if (app === 'locate' || app === 'plocate' || app === 'mlocate') return targets(/^(?:-[iberc]+|--ignore-case|--basename|--existing|--regex|--count)$/);
  if (app === 'fd' || app === 'fdfind') {
    let i = 0;
    while (i < operands.length) {
      const option = operands[i];
      if (/^(?:-[HILisahu]+|--hidden|--no-ignore|--follow|--ignore-case|--case-sensitive|--absolute-path|--glob|--fixed-strings)$/.test(option)) { i++; continue; }
      if (/^(?:-t|--type|-e|--extension|-d|--max-depth|-E|--exclude)$/.test(option) && value(operands[i + 1])) { i += 2; continue; }
      break;
    }
    return targets(undefined, i);
  }
  if (app === 'find') {
    let i = 0;
    while (/^-[HLP]$/.test(operands[i] ?? '')) i++;
    const paths: string[] = [], patterns: string[] = [];
    while (value(operands[i]) && !/^[!()]/.test(operands[i])) paths.push(operands[i++]);
    for (; i < operands.length; i++) {
      const option = operands[i];
      if (/^-(?:name|iname|path|ipath|regex|iregex)$/.test(option) && value(operands[i + 1])) patterns.push(operands[++i]);
      else if ((option === '-type' && /^[bcdpfls]$/.test(operands[i + 1] ?? '')) || (/^-(?:maxdepth|mindepth)$/.test(option) && /^\d+$/.test(operands[i + 1] ?? ''))) i++;
      else if (!/^(?:-print|-print0|-a|-and)$/.test(option)) return;
    }
    return patterns.length ? patterns.join(', ') : paths.length ? paths.join(', ') : undefined;
  }
}

export function shellInspection(command: string, cwd?: string) {
  const args = inspectionArgs(command);
  if (!args) return;
  const app = executable(args[0]), operands = args.slice(1);
  if (operands.some(arg => /^(?:-\?|--help|--version)$/.test(arg))) return;
  const git = gitInspection(args);
  if (git) return { kind: git, target: '' } as const;
  const lookup = lookupSearch(simpleShellArgs(command, true));
  if (lookup) return { kind: 'search', target: lookup } as const;
  if (app === 'ls' || app === 'get-childitem' || app === 'gci' || app === 'dir') {
    const paths: string[] = [];
    for (const arg of operands) {
      if (arg === '--') continue;
      if (app === 'ls' && /^(?:-[aAlhtrRF1dSGp]+|--(?:all|almost-all|human-readable|recursive|directory|color(?:=(?:auto|always|never))?))$/.test(arg)) continue;
      if (app !== 'ls' && /^-(?:LiteralPath|Path|File|Directory|Force|Name|Recurse)$/i.test(arg)) continue;
      if (!literalPath(arg) || arg.startsWith('/?')) return;
      paths.push(arg);
    }
    return { kind: 'list', target: paths.join(', ') || cwd || '.' } as const;
  }
  const gitGrep = app === 'git' && operands[0] === 'grep';
  if (app !== 'rg' && app !== 'grep' && !gitGrep) return;
  if (gitGrep) operands.shift();
  if (app === 'rg' && operands[0] === '--files' && operands.slice(1).every(literalPath)) return { kind: 'list', target: operands.slice(1).join(', ') || cwd || '.' } as const;
  for (let i = 0; i < operands.length; i++) {
    const arg = operands[i];
    if (arg === '-e' || arg === '--regexp' || arg === '--') {
      const term = operands[i + 1];
      if (term) return { kind: 'search', target: term } as const;
      break;
    }
    if (arg.startsWith('--regexp=')) return { kind: 'search', target: arg.slice(9) } as const;
    if (/^(?:-g|-A|-B|-C|-m|--glob|--iglob|--max-count|--before-context|--after-context|--context|--include|--exclude|--exclude-dir|--type|-t|-T)$/.test(arg)) { i++; continue; }
    if (/^-[rRinHhFSEPwlLcvqoxIsab]+$/.test(arg) || /^--(?:hidden|no-ignore|ignore-case|smart-case|line-number|with-filename|fixed-strings|heading|no-heading|json|column|recursive|color(?:=(?:auto|always|never))?)$/.test(arg) || /^--(?:glob|iglob|include|exclude|type|type-not)=/.test(arg)) continue;
    if (arg.startsWith('-')) return;
    return { kind: 'search', target: arg } as const;
  }
}

// Java launcher and compiler have different operand grammars. Read only
// literal options with known arity; an unknown option falls back to raw.
function javaTarget(argv: readonly string[] | undefined) {
  if (!argv) return;
  const app = executable(argv[0]);
  const options = argv.slice(1);
  if (app === 'java') {
    for (let i = 0; i < options.length; i++) {
      const arg = options[i];
      if (['-jar', '-m', '--module'].includes(arg)) {
        const target = options[i + 1];
        return literalPath(target ?? '') ? target : undefined;
      }
      if (/^--module=.+$/.test(arg)) {
        const target = arg.slice('--module='.length);
        return literalPath(target) ? target : undefined;
      }
      if (/^(?:-cp|-classpath|--class-path|-p|--module-path|--add-modules|--add-opens|--add-exports|--source)$/.test(arg)) {
        if (!options[++i]) return;
        continue;
      }
      if (/^--(?:class-path|module-path|add-modules|add-opens|add-exports|source)=.+$/.test(arg) ||
          /^(?:-D[^=]+(?:=.*)?|-X(?:mx|ms|ss).+|-ea|-da|-enableassertions|-disableassertions|--enable-preview)$/.test(arg)) continue;
      if (literalPath(arg) && !arg.startsWith('@')) return arg;
      return;
    }
  } else if (app === 'javac') {
    const sources: string[] = [];
    for (let i = 0; i < options.length; i++) {
      const arg = options[i];
      if (/^(?:-d|-s|-h|-cp|-classpath|--class-path|-p|--module-path|--module-source-path|-source|--source|-target|--target|--release|-encoding|-processor|-processorpath|--processor-path)$/.test(arg)) {
        if (!options[++i]) return;
      } else if (/^--(?:class-path|module-path|module-source-path|source|target|release|processor-path)=.+$/.test(arg) ||
          /^(?:-g(?::[a-z,]+)?|-O|-Werror|-nowarn|-verbose|-deprecation|-parameters|-Xlint(?::[^ ]+)?|--enable-preview|-proc:(?:none|full))$/.test(arg)) continue;
      else if (literalPath(arg) && /\.java$/i.test(arg) && !arg.startsWith('@')) sources.push(arg);
      else return;
    }
    if (sources.length) return sources.join(', ');
  }
}

// Derived display-only fields. For ambiguous shell expressions retain the
// original command headline rather than treating expressions as literal argv.
export function shellHeadlineArguments(command: string, args: unknown) {
  const producer = shellDisplayProducer(command);
  const argv = simpleShellArgs(producer);
  const literal = argv && !argv.slice(1).some(arg => /[$`\r\n]/.test(arg)) ? argv : undefined;
  // Python identity must not depend on successfully extracting script bytes
  // (e.g. a live/partial heredoc or an expanded shell argument). The same
  // invocation recognizer drives the icon and compact headline; extraction
  // only controls whether the full-screen formatted input can show Python.
  const python = isPythonCommand(producer);
  const sqlite = isSqliteCommand(producer);
  let pythonModule: string | undefined, pythonScript: string | undefined;
  if (python && literal) {
    let i = 1;
    if (executable(literal[0]) === 'py' && /^-3(?:\.\d+)?$/.test(literal[i] ?? '')) i++;
    while (/^-(?:u|B|I|E|S|s)$/.test(literal[i] ?? '')) i++;
    if (literal[i] === '-m' && literal[i + 1] && !literal[i + 1].startsWith('-')) pythonModule = literal[i + 1];
    else if (literal[i] && !literal[i].startsWith('-') && /\.py$/i.test(literal[i])) pythonScript = literal[i];
  }
  return { ...(args && typeof args === 'object' ? args : {}), argv: literal,
    python, pythonModule, pythonScript, sqlite, sqliteDatabase: sqlite ? sqliteDatabase(literal) : undefined, inlinePython: inlinePython(producer) !== undefined, inlineNode: inlineNode(producer) !== undefined, javaTarget: javaTarget(literal) };
}

export function shellScriptFacts(command: string) {
  const producer = shellDisplayProducer(command);
  const argv = inspectionArgs(producer);
  const read = !argv ? shellFileRead(producer) : undefined;
  const partial = partialShellExecutable(producer);
  const first = argv ? executable(argv[0]) : read?.executable ?? shellFileEdit(producer)?.executable ?? partial;
  // Heredocs retain an exact executable identity without treating their body as argv.
  const stage = shellSequence(shellCommandLabel(producer), true);
  const head = stage?.length === 1 && stage[0].heredocHead ? simpleShellArgs(stage[0].heredocHead) : undefined;
  const literal = simpleShellArgs(producer);
  const identity = first ?? (head ? executable(head[0]) : undefined);
  return { executable: identity ?? '', partial: !!partial, transformed: !!wrappedCommand(command) || !!limitedCommand(command)?.transformed,
    compoundRead: !!read?.compound, compiler: compilerLanguage(literal ?? (partial ? [partial] : undefined)),
    argv: literal, git: gitInspection(argv) };
}

const suffixes: Record<string, ToolRenderingLanguage> = {
  bash: 'bash', sh: 'bash', zsh: 'bash', c: 'c', h: 'c', cc: 'cpp', cpp: 'cpp', cxx: 'cpp', hpp: 'cpp', css: 'css', go: 'go', html: 'html', java: 'java', js: 'javascript', jsx: 'javascript', mjs: 'javascript', json: 'json', md: 'markdown', ps1: 'powershell', py: 'python', rb: 'ruby', rs: 'rust', sql: 'sql', toml: 'toml', ts: 'typescript', tsx: 'tsx', xml: 'xml', yaml: 'yaml', yml: 'yaml',
};
export function languageForFile(file: string): ToolRenderingLanguage | undefined {
  const suffix = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase();
  return suffix && Object.hasOwn(suffixes, suffix) ? suffixes[suffix] : undefined;
}

export function numberedLines(raw: string, command: string) {
  if (raw.length > limit) return;
  const lines = raw.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length > lineLimit) return;
  const parsed = lines.map(line => /^ *(\d+)\t(.*)$/.exec(line));
  if (!parsed.some(Boolean) || parsed.some((match, index) => !match && lines[index].trim())) return;
  const producer = shellDisplayProducer(command);
  const args = simpleShellArgs(producer);
  const read = shellFileRead(producer);
  const language = read?.paths.length === 1 ? languageForFile(read.paths[0]) : args && languageForFile(args.at(-1) ?? '');
  return { numbers: parsed.map(line => line?.[1] ?? ''), source: parsed.map((line, i) => line?.[2] ?? lines[i]).join('\n'), language };
}

type SearchLine = { number?: string; text: string; matches: Array<[number, number]> };
export type SearchGroup = { path: string; lines: SearchLine[] };
function textFields(value: unknown): value is { text: string } {
  return !!value && typeof value === 'object' && 'text' in value && typeof value.text === 'string';
}
function searchPattern(command: string) {
  const args = inspectionArgs(command)?.slice(1) ?? [];
  let insensitive = false, fixed = false, smart = false;
  let term: string | undefined, path: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') { term = args[++i]; if (i + 2 === args.length) path = args[i + 1]; break; }
    if (arg === '-e' || arg === '--regexp') { term = args[++i]; if (i + 2 === args.length) path = args[i + 1]; break; }
    if (arg === '-i' || arg === '--ignore-case') insensitive = true;
    else if (arg === '-S' || arg === '--smart-case') smart = true;
    else if (arg === '-F' || arg === '--fixed-strings') fixed = true;
    else if (/^-[rniFNSwHs]+$/.test(arg)) { insensitive ||= arg.includes('i'); fixed ||= arg.includes('F'); smart ||= arg.includes('S'); }
    else if (['--heading', '--no-heading', '--line-number', '--no-line-number', '--with-filename', '--no-filename', '--hidden', '--column'].includes(arg)) continue;
    else if (arg.startsWith('-')) return;
    else { term = arg; if (i + 2 === args.length) path = args[i + 1]; break; }
  }
  return term && /^[\x20-\x7e]{1,100}$/.test(term) && (fixed || !/[\\.^$`*+?()[\]{}|]/.test(term))
    ? { term, path: path && /\.[\w-]+$/.test(path) ? path : undefined, insensitive: insensitive || smart && term === term.toLowerCase(), word: args.includes('-w') || args.some(arg => /^-[niFNSwHs]+$/.test(arg) && arg.includes('w')) } : undefined;
}

export function searchGroups(raw: string, command: string): SearchGroup[] | undefined {
  if (raw.length > limit) return;
  const lines = raw.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.length > lineLimit) return;
  const groups = new Map<string, SearchLine[]>();
  const add = (path: string, line: SearchLine) => {
    if (!groups.has(path)) groups.set(path, []);
    groups.get(path)!.push(line);
  };
  if (lines[0]?.startsWith('{')) {
    const decoder = new TextDecoder('utf-8', { fatal: true }), encoder = new TextEncoder();
    for (const line of lines) {
      let item;
      try { item = JSON.parse(line); } catch { return; }
      if (item?.type === 'begin' || item?.type === 'end' || item?.type === 'summary') continue;
      const data = item?.data;
      if (!['match', 'context'].includes(item?.type) || !textFields(data?.path) || !textFields(data?.lines)) return;
      const text = data.lines.text.replace(/\r?\n$/, '');
      const bytes = encoder.encode(text);
      const matches: SearchLine['matches'] = [];
      let prev = 0;
      if (Array.isArray(data.submatches)) for (const match of data.submatches) {
        const { start, end } = match ?? {};
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < prev || start >= end || end > bytes.length) return;
        try { matches.push([decoder.decode(bytes.subarray(0, start)).length, decoder.decode(bytes.subarray(0, end)).length]); }
        catch { return; }
        prev = end;
      }
      add(data.path.text, { text, matches, number: Number.isSafeInteger(data.line_number) ? String(data.line_number) : undefined });
    }
  } else {
    const pattern = searchPattern(command);
    const args = inspectionArgs(command)?.slice(1) ?? [];
    const hasColumn = args.includes('--column') || args.includes('--vimgrep');
    const fullLine = hasColumn ? /^((?:[a-z]:[\\/])?[^:]+):(\d+):\d+:(.*)$/i : /^((?:[a-z]:[\\/])?[^:]+):(\d+):(.*)$/i;
    const shortLine = hasColumn ? /^(\d+):\d+:(.*)$/ : /^(\d+):(.*)$/;
    let heading = '';
    for (const line of lines) {
      if (!line) { heading = ''; continue; }
      if (/\x1b/.test(line)) return;
      const full = fullLine.exec(line);
      const short = shortLine.exec(line);
      const pathOnly = /^((?:[a-z]:[\\/])?[^:]+[/\\.][^:]*):(.*)$/i.exec(line);
      const explicitFile = !!pattern?.path && !full && !short && !pathOnly;
      const body = full?.[3] ?? short?.[2] ?? pathOnly?.[2] ?? (explicitFile ? line : undefined);
      if (body === undefined) {
        if (!heading && /[/\\.]/.test(line) && !line.includes(': ')) { heading = line; continue; }
        return;
      }
      const matches: SearchLine['matches'] = [];
      if (pattern) {
        const needle = pattern.insensitive ? pattern.term.toLowerCase() : pattern.term;
        // ASCII case fold preserves offsets when the line contains Unicode.
        const hay = pattern.insensitive ? body.replace(/[A-Z]/g, char => char.toLowerCase()) : body;
        for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) {
          if (!pattern.word || !/[\p{L}\p{N}_]/u.test(body[i - 1] ?? '') && !/[\p{L}\p{N}_]/u.test(body[i + needle.length] ?? '')) matches.push([i, i + needle.length]);
        }
      }
      if (explicitFile && !matches.length) return;
      add(full?.[1] ?? pathOnly?.[1] ?? (heading || pattern?.path || 'Matches'), { text: body, matches, number: full?.[2] ?? short?.[1] });
    }
  }
  return groups.size ? Array.from(groups, ([path, groupLines]) => ({ path, lines: groupLines })) : undefined;
}

export type StyledSourcePart = { text: string; color?: string };
// Partition tokens at match boundaries without changing text or fragmenting
// a single hit into several separate marks.
export function splitMatchedTokens(text: string, tokens: readonly StyledSourcePart[] | undefined, matches: ReadonlyArray<readonly [number, number]>) {
  const pieces = tokens ?? [{ text }];
  const groups: Array<{ matched: boolean; pieces: StyledSourcePart[] }> = [];
  let offset = 0, tokenIndex = 0, tokenOffset = 0;
  const take = (end: number, matched: boolean) => {
    if (offset === end) return;
    const group: StyledSourcePart[] = [];
    while (offset < end && tokenIndex < pieces.length) {
      const token = pieces[tokenIndex];
      const length = Math.min(token.text.length - tokenOffset, end - offset);
      if (length) group.push({ text: token.text.slice(tokenOffset, tokenOffset + length), color: token.color });
      offset += length;
      tokenOffset += length;
      if (tokenOffset >= token.text.length) { tokenIndex++; tokenOffset = 0; }
    }
    if (offset < end) { group.push({ text: text.slice(offset, end) }); offset = end; }
    groups.push({ matched, pieces: group });
  };
  for (const [start, end] of matches) { take(start, false); take(end, true); }
  take(text.length, false);
  return groups;
}
