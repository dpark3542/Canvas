// Display-only subset of sed's print grammar. Recognize literal source
// selection without executing sed, compiling a regular expression, or
// treating arbitrary sed programs as file reads. A script with another
// command (such as w, e, s, or an in-place option) remains a shell call.
function printScript(script: string) {
  let i = 0, prints = 0;
  const horizontal = () => { while (/[ \t]/.test(script[i] ?? '')) i++; };
  const separator = () => { while (/[ \t;\r\n]/.test(script[i] ?? '')) i++; };
  function bracketExpression() {
    i++; // [
    if (script[i] === '^') i++;
    if (script[i] === ']') i++; // literal closing bracket at the start
    while (i < script.length) {
      if (script[i] === '\n' || script[i] === '\r') return false;
      if (script[i] === '\\') { i += 2; continue; }
      if (script[i] === ']') { i++; return true; }
      if (script[i] === '[' && /[:.=]/.test(script[i + 1] ?? '')) {
        const end = script.indexOf(script[i + 1] + ']', i + 2);
        if (end < 0) return false;
        i = end + 2;
      } else i++;
    }
    return false;
  }
  function regexAddress(delimiter: string) {
    while (i < script.length) {
      const char = script[i];
      if (char === '\n' || char === '\r') return false;
      if (char === delimiter) {
        i++;
        // GNU sed address modifiers, independent of its regex syntax.
        while (/[IM]/.test(script[i] ?? '')) i++;
        return true;
      }
      if (char === '\\') { i += 2; continue; }
      if (char === '[') { if (!bracketExpression()) return false; continue; }
      i++;
    }
    return false;
  }
  // true = known address, false = malformed explicit address,
  // undefined = no address at this position.
  function address(second = false): boolean | undefined {
    horizontal();
    if (script[i] === '$') { i++; return true; }
    const number = (second ? /^(?:\d+(?:~\d+)?|[+~]\d+)/ : /^\d+(?:~\d+)?/).exec(script.slice(i));
    if (number) { i += number[0].length; return true; }
    if (script[i] === '/') { i++; return regexAddress('/'); }
    if (script[i] === '\\') {
      // POSIX alternate delimiters: \%pattern% for paths containing '/'.
      const delimiter = script[i + 1];
      if (!delimiter || /[\\\r\n]/.test(delimiter)) return false;
      i += 2;
      return regexAddress(delimiter);
    }
  }
  separator();
  while (i < script.length) {
    const first = address();
    if (first === false) return false;
    horizontal();
    if (script[i] === ',') {
      if (!first) return false;
      i++;
      if (address(true) !== true) return false;
      horizontal();
    }
    if (script[i] === '!') { i++; horizontal(); }
    if (script[i] !== 'p' && script[i] !== 'P') return false;
    i++; prints++;
    horizontal();
    if (i < script.length && !/[;\r\n]/.test(script[i])) return false;
    separator();
  }
  return prints > 0;
}

export function sedPrintOperands(args: readonly string[]): string[] | undefined {
  let quiet = false, i = 0;
  const scripts: string[] = [];
  while (i < args.length) {
    const option = args[i];
    if (option === '--') { i++; break; }
    if (option === '--quiet' || option === '--silent') { quiet = true; i++; continue; }
    if (['--regexp-extended', '--unbuffered', '--separate', '--posix', '--sandbox'].includes(option)) { i++; continue; }
    if (option === '--expression') {
      if (args[i + 1] === undefined) return;
      scripts.push(args[i + 1]); i += 2; continue;
    }
    if (option.startsWith('--expression=')) { scripts.push(option.slice('--expression='.length)); i++; continue; }
    if (!option.startsWith('-') || option === '-') break;
    if (option.startsWith('--')) return;
    // Parse short option clusters; -e consumes the rest of the option or
    // the next argv. For example, -ne SCRIPT and -neSCRIPT are equivalent.
    for (let j = 1; j < option.length; j++) {
      const flag = option[j];
      if (flag === 'n') quiet = true;
      else if (flag === 'e') {
        const attached = option.slice(j + 1);
        if (attached) scripts.push(attached);
        else if (args[++i] !== undefined) scripts.push(args[i]);
        else return;
        break;
      } else if (!/[Ersu]/.test(flag)) return;
    }
    i++;
  }
  if (!scripts.length && args[i] !== undefined) scripts.push(args[i++]);
  if (!quiet || !scripts.length || !scripts.every(printScript)) return;
  return args.slice(i);
}
