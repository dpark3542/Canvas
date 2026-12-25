import { literalSingleQuotedWord, shellCommandIdentityLabel, shellCommandLabel } from './shell-command.ts';

const executable = String.raw`python(?:3(?:\.\d+)?)?(?:\.exe)?`;
const launcher = String.raw`(?:&[ \t]+)?(?:"(?:[^"\n]+[\\/])?${executable}"|'(?:[^'\n]+[\\/])?${executable}'|(?:[^\s"'|;&<>]+[\\/])?${executable}|py(?:\.exe)?(?:[ \t]+-3(?:\.\d+)?)?)(?:[ \t]+-(?:u|B|I|E|S|s))*`;
const runStdin = new RegExp(String.raw`^${launcher}[ \t]+-[ \t]*$`, 'i');
const runInline = new RegExp(String.raw`^${launcher}[ \t]+-c[ \t]+([\s\S]+)$`, 'i');
const heredoc = new RegExp(String.raw`^${launcher}(?:[ \t]+-)?[ \t]*<<(-?)[ \t]*(['"]?)([A-Za-z_][\w-]*)\2[ \t]*\n([\s\S]*)$`, 'i');

// Identify the interpreter invocation, regardless of whether its source is
// available (a script path, module, stdin, or inline source).
const startsPython = new RegExp(String.raw`^${launcher}(?=$|[\s<>])`, 'i');
const powershellLauncher = /^\s*["']?(?:[^"'\n]*[\\/])?(?:powershell|pwsh)(?:\.exe)?["']?\s/i;

export function isPythonCommand(command: string): boolean {
  const shell = shellCommandIdentityLabel(command).replace(/\r\n/g, '\n');
  if (startsPython.test(shell)) return true;
  const pipe = /^@'\n([\s\S]*?)\n'@[ \t]*\|[ \t]*(.+)$/.exec(shell);
  return !!pipe && runStdin.test(pipe[2]) && !/^'@/m.test(pipe[1]);
}

// Read only literal source present in a command. Do not guess at expansions,
// command chains, arbitrary shell syntax, or the contents of a script path.
export function inlinePython(command: string): string | undefined {
  const shell = shellCommandLabel(command).replace(/\r\n/g, '\n');
  const here = heredoc.exec(shell);
  if (here) {
    const [, stripTabs, quote, delimiter, body] = here;
    const lines = body.split('\n').map(line => stripTabs ? line.replace(/^\t+/, '') : line);
    // In an unquoted heredoc, the shell can expand or rewrite this
    // text before Python sees it. Only highlight a known literal body.
    const firstTerminator = lines.indexOf(delimiter);
    if (firstTerminator <= 0 || lines.slice(firstTerminator + 1).some(line => !/^[ \t]*$/.test(line))) return;
    const source = lines.slice(0, firstTerminator).join('\n');
    if (!quote && (/[$`]/.test(source) || /\\(?:[\\\n]|$)/.test(source))) return;
    return source || undefined;
  }
  const pipe = /^@'\n([\s\S]*?)\n'@[ \t]*\|[ \t]*(.+)$/.exec(shell);
  if (pipe && runStdin.test(pipe[2]) && !/^'@/m.test(pipe[1])) return pipe[1] || undefined;
  const argument = runInline.exec(shell)?.[1];
  if (!argument) return;
  const psHere = /^@'\n([\s\S]*?)\n'@$/.exec(argument);
  if (psHere && !/^'@/m.test(psHere[1])) return psHere[1] || undefined;
  const powershell = powershellLauncher.test(command);
  if (powershell && /^'(?:[^']|'')*'$/.test(argument)) return argument.slice(1, -1).replace(/''/g, "'") || undefined;
  const literal = literalSingleQuotedWord(argument);
  if (literal !== undefined) return literal || undefined;
  // Decode only known literal escapes. Interpolation is left as a shell command.
  const doubleQuoted = /^"((?:[^"\\$`]|\\[^\r])*)"$/.exec(argument);
  if (doubleQuoted && !powershell) return doubleQuoted[1].replace(/\\(["\\$`\n])/g, (_, char) => char === '\n' ? '' : char) || undefined;
  if (doubleQuoted && !doubleQuoted[1].includes('\\')) return doubleQuoted[1] || undefined;
}
