const limit = 64_000;
const headings = ['Staged', 'Unstaged', 'Untracked', 'Conflicts'] as const;
export function gitStatusGroups(raw: string) {
  if (raw.length > limit || /[\0\x1b]/.test(raw)) return;
  const groups = new Map<string, string[]>();
  const add = (label: string, line: string) => {
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label)!.push(line);
  };
  let section: string | undefined;
  for (const line of raw.trimEnd().split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (/^(?:## |On branch |HEAD detached |Your branch |nothing to commit|no changes added to commit|All conflicts fixed but)/.test(line)) { add('Summary', line); continue; }
    const label = ({ 'Changes to be committed:': 'Staged', 'Changes not staged for commit:': 'Unstaged', 'Untracked files:': 'Untracked', 'Unmerged paths:': 'Conflicts' } as Record<string, string>)[line];
    if (label) { section = label; continue; }
    if (section && /^\s+\(/.test(line)) continue;
    if (section && /^\t\S/.test(line)) { add(section, line.replace(/^\t/, '')); continue; }
    const short = /^([ MADRCUT?!])([ MADRCUT?!]) (.+)$/.exec(line);
    if (!short) return;
    const [, x, y, path] = short;
    if (x === '?' && y === '?') add('Untracked', path);
    else if (x === '!' && y === '!') add('Ignored', path);
    else if (/^(?:DD|AU|UD|UA|DU|AA|UU)$/.test(x + y)) add('Conflicts', line);
    else if (/^[ MADRCT]{2}$/.test(x + y) && x + y !== '  ') {
      if (x !== ' ') add('Staged', x + ' ' + path);
      if (y !== ' ') add('Unstaged', y + ' ' + path);
    } else return;
  }
  return groups.size ? ['Summary', ...headings, 'Ignored'].flatMap(label => groups.has(label) ? [{ label, lines: groups.get(label)! }] : []) : undefined;
}

export function gitDiffPatches(raw: string) {
  if (raw.length > limit || /[\0\x1b]/.test(raw) || !/^diff --git .+\n/.test(raw)) return;
  const chunks = raw.split(/(?=^diff --git )/m);
  return chunks.map(diff => {
    const to = /^\+\+\+ (.+)$/m.exec(diff)?.[1], from = /^--- (.+)$/m.exec(diff)?.[1];
    const name = to === '/dev/null' ? from : to;
    const path = name?.replace(/^[ab]\//, '') ?? diff.slice(0, diff.indexOf('\n')).replace(/^diff --git /, '');
    return { path, diff };
  });
}
