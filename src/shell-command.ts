/** A single literal POSIX word, including the two common escaped-apostrophe
 * forms emitted by shell-join implementations. No interpolation/evaluation. */
export function literalSingleQuotedWord(word: string): string | undefined {
  if (/^'(?:[^']|'\\''|'"'"')*'$/.test(word)) return word.slice(1, -1).replace(/'\\''|'"'"'/g, "'");
}

/** Decode a single shell-serialized argv word by concatenating its quote
 * fragments. The native launcher argument may switch quote styles several
 * times (e.g. "rg -g '"'"'!*.json'"'"' needle ."). There is no execution,
 * interpolation, or interpretation of the command inside that argument. */
function posixLauncherWord(word: string, allowUnfinished = false): string | undefined {
  let quote = '', result = '';
  for (let i = 0; i < word.length; i++) {
    const char = word[i];
    if (quote === "'") {
      if (char === quote) quote = ''; else result += char;
    } else if (quote === '"') {
      if (char === quote) quote = '';
      else if (char === '\\' && /["\\$`\n]/.test(word[i + 1] ?? '')) {
        if (word[++i] !== '\n') result += word[i];
      } else result += char;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === '\\') {
      if (++i >= word.length) return allowUnfinished ? result : undefined;
      if (word[i] !== '\n') result += word[i];
    } else {
      // More than one outer word, an operator, or an unquoted substitution
      // is not a single serialized argument. Never swallow those boundaries.
      if (/[\s|&;<>()$`*?\[\]{}#]/u.test(char)) return;
      result += char;
    }
  }
  return quote && !allowUnfinished ? undefined : result;
}

// Strip only known shell launcher envelopes for display; keep the native
// command unchanged in history and when copying it.
function commandLabel(command: string, allowUnfinished = false) {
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
  // Decode the full serialized launcher word once, not the first quoted
  // fragment. Leave already-unwrapped or ambiguous payloads untouched.
  if (posix) return posixLauncherWord(payload, allowUnfinished)?.trimStart() || payload;
  const quote = payload[0];
  const wrapped = (quote === '"' || quote === "'") && payload.length > 1 && payload.at(-1) === quote;
  if (!wrapped) {
    if (allowUnfinished && (quote === '"' || quote === "'")) {
      // Only claim an unfinished Windows launcher when no unescaped closing
      // quote has been observed. This is not an available complete argument.
      let closed = false;
      for (let i = 1; i < payload.length; i++) {
        if (quote === '"' && payload[i] === '\\') { i++; continue; }
        if (payload[i] === quote) {
          if (/^(?:powershell|pwsh)(?:\.exe)?$/.test(shell ?? '') && quote === "'" && payload[i + 1] === quote) { i++; continue; }
          closed = true; break;
        }
      }
      if (!closed) return (quote === "'" && /^(?:powershell|pwsh)(?:\.exe)?$/.test(shell ?? '') ? payload.slice(1).replace(/''/g, "'") : payload.slice(1)).trimStart();
    }
    return payload;
  }
  // An initial quoted executable can be followed by redirects or shell
  // operators. Only peel a quote if it encloses the entire payload.
  let escaped = false;
  for (let index = 1; index < payload.length - 1; index++) {
    if (escaped) { escaped = false; continue; }
    if (payload[index] === '\\' && quote === '"') { escaped = true; continue; }
    if (payload[index] === quote) {
      if (shell !== 'cmd' && shell !== 'cmd.exe' && payload[index + 1] === quote && index < payload.length - 2) { index++; continue; }
      return payload;
    }
  }
  const inner = payload.slice(1, -1);
  if (/^(?:powershell|pwsh)(?:\.exe)?$/.test(shell ?? '') && quote === "'") return inner.replace(/''/g, "'").trimStart() || command;
  return inner.trimStart() || command;
}


export const shellCommandLabel = (command: string) => commandLabel(command);
/** An unfinished launcher argument can establish the executable prefix, but
 * it must never be used to extract literal code or change the raw input. */
export const shellCommandIdentityLabel = (command: string) => commandLabel(command, true);
