/** A single literal POSIX word, including the two common escaped-apostrophe
 * forms emitted by shell-join implementations. No interpolation/evaluation. */
export function literalSingleQuotedWord(word: string): string | undefined {
  if (/^'(?:[^']|'\\''|'"'"')*'$/.test(word)) return word.slice(1, -1).replace(/'\\''|'"'"'/g, "'");
}

// Strip only known shell launcher envelopes for display; keep the native
// command unchanged in history and when copying it.
export function shellCommandLabel(command: string) {
  command = command.trim();
  const match = /^\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|(\S+))\s+([\s\S]+)$/.exec(command);
  if (!match) return command;
  const shell = (match[1] ?? match[2] ?? match[3]).split(/[\\/]/).at(-1)?.toLowerCase();
  const options = shell === 'cmd.exe' || shell === 'cmd' ? /^(?:\/d\s+|\/s\s+)*\/c\s+([\s\S]+)$/i
    : /^(?:powershell|pwsh)(?:\.exe)?$/.test(shell ?? '') ? /^(?:(?:-noprofile|-nologo|-noninteractive)\s+)*(?:-command|-c)\s+([\s\S]+)$/i
    : /^(?:bash|zsh|sh)(?:\.exe)?$/.test(shell ?? '') ? /^(?:-lc|-cl|-c)\s+([\s\S]+)$/ : undefined;
  const payload = options?.exec(match[4])?.[1]?.trim();
  if (!payload) return command;
  const posix = /^(?:bash|zsh|sh)(?:\.exe)?$/.test(shell ?? '');
  // Codex can render a shell argv as a shell-escaped word. Decode the
  // literal quote sequence rather than leaving the opening quote in front
  // of the executable (e.g. 'python -c '"'"'print(1)'"'"'').
  const literal = posix ? literalSingleQuotedWord(payload) : undefined;
  if (literal !== undefined) return literal.trimStart() || command;
  const quote = payload[0];
  const wrapped = (quote === '"' || quote === "'") && payload.length > 1 && payload.at(-1) === quote;
  if (!wrapped) return payload;
  // An initial quoted executable can be followed by redirects or shell
  // operators. Only peel a quote if it encloses the entire payload.
  let escaped = false;
  for (let index = 1; index < payload.length - 1; index++) {
    if (escaped) { escaped = false; continue; }
    if (payload[index] === '\\' && (quote === '"' || /^(?:bash|zsh|sh)(?:\.exe)?$/.test(shell ?? ''))) { escaped = true; continue; }
    if (payload[index] === quote) {
      if (shell !== 'cmd' && shell !== 'cmd.exe' && payload[index + 1] === quote && index < payload.length - 2) { index++; continue; }
      return payload;
    }
  }
  const inner = payload.slice(1, -1);
  if (/^(?:powershell|pwsh)(?:\.exe)?$/.test(shell ?? '') && quote === "'") return inner.replace(/''/g, "'").trimStart() || command;
  return (posix && quote === '"' ? inner.replace(/\\(["\\$`\n])/g, (_, char) => char === '\n' ? '' : char) : inner).trimStart() || command;
}
