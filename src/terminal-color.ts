/** ANSI SGR foreground/background and text attributes; no terminal commands
 * are executed. Indexed colors use the standard 16/256-color terminal palette,
 * whose first 16 entries a real terminal can customize. Truecolor is exact. */
export type TerminalStyle = { color?: string; backgroundColor?: string; fontWeight?: 700; fontStyle?: 'italic'; textDecoration?: string; opacity?: number };
export type TerminalPart = { text: string; style?: TerminalStyle };
const base = ['#000000','#800000','#008000','#808000','#000080','#800080','#008080','#c0c0c0',
  '#808080','#ff0000','#00ff00','#ffff00','#0000ff','#ff00ff','#00ffff','#ffffff'];
export function terminalColor(n: number): string | undefined {
  if (!Number.isInteger(n) || n < 0 || n > 255) return;
  if (n < 16) return base[n];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v}, ${v}, ${v})`; }
  const i = n - 16, values = [0,95,135,175,215,255];
  return `rgb(${values[Math.floor(i/36)]}, ${values[Math.floor(i/6)%6]}, ${values[i%6]})`;
}
function sgr(style: TerminalStyle, codes: number[]): TerminalStyle {
  let out = { ...style };
  for (let i = 0; i < codes.length; i++) {
    const n = codes[i];
    if (n === 0) out = {};
    else if (n === 1) out.fontWeight = 700;
    else if (n === 2) out.opacity = .65;
    else if (n === 3) out.fontStyle = 'italic';
    else if (n === 4) out.textDecoration = 'underline';
    else if (n === 9) out.textDecoration = 'line-through';
    else if (n === 22) { delete out.fontWeight; delete out.opacity; }
    else if (n === 23) delete out.fontStyle;
    else if (n === 24 || n === 29) delete out.textDecoration;
    else if (n === 39) delete out.color;
    else if (n === 49) delete out.backgroundColor;
    else if (n >= 30 && n <= 37) out.color = terminalColor(n - 30);
    else if (n >= 90 && n <= 97) out.color = terminalColor(n - 90 + 8);
    else if (n >= 40 && n <= 47) out.backgroundColor = terminalColor(n - 40);
    else if (n >= 100 && n <= 107) out.backgroundColor = terminalColor(n - 100 + 8);
    else if (n === 38 || n === 48) {
      const key = n === 38 ? 'color' : 'backgroundColor';
      if (codes[i+1] === 5 && i+2 < codes.length) {
        const value = terminalColor(codes[i+2]); if (value) out[key] = value; i += 2;
      } else if (codes[i+1] === 2 && i+4 < codes.length) {
        const rgb = codes.slice(i+2,i+5);
        if (rgb.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) out[key] = `rgb(${rgb.join(', ')})`;
        i += 4;
      } else break; // don't mistake malformed color operands for attributes
    }
  }
  return out;
}
export function terminalParts(text: string): TerminalPart[] | undefined {
  if (!text.includes('\x1b[') || text.length > 1_000_000) return;
  const result: TerminalPart[] = [];
  let style: TerminalStyle = {}, pos = 0, matched = false;
  // K is erase-in-line, often emitted by GCC after a color change.
  // Ignore only these formatting controls; the raw output remains exact.
  for (const match of text.matchAll(/\x1b\[([0-9;:]*)([mK])/g)) {
    if (match.index > pos) result.push({ text: text.slice(pos, match.index), style });
    pos = match.index + match[0].length;
    if (match[2] === 'm') {
      matched = true;
      // Support ECMA/ISO colon RGB with an omitted color-space ID.
      const params = match[1].replace(/([34]8):2::/g,'$1;2;').replace(/:/g,';');
      style = sgr(style, params.split(';').map(Number));
    }
    if (result.length > 12_000) return;
  }
  if (!matched) return;
  if (pos < text.length) result.push({ text: text.slice(pos), style });
  return result;
}
