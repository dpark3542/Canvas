import { execFileSync } from 'node:child_process';

// The first Canvas commit is v0.1.0. Count only first-parent commits so merging
// a branch advances main exactly once, regardless of the branch's length.
const baselineCommit = '0cb84d56ae791d2d3741d87eae7d4303d90319f7';

export function canvasBuildVersion(root: string, packageVersion: string, baseline = baselineCommit): string | null {
  const base = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.\d+(?:[-+][\w.+-]+)?$/.exec(packageVersion);
  if (!base) return null;
  const git = (...args: string[]) => execFileSync('git', ['--no-replace-objects', '-C', root, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, windowsHide: true,
  }).trim();
  try {
    const [shallow, prefix, head] = git('rev-parse', '--is-shallow-repository', '--show-prefix', 'HEAD').split(/\r?\n/);
    // Don't report another project's history, or a shallow history that only
    // contains a suffix of the real version sequence. Git's empty prefix
    // means we're at the worktree root without comparing MSYS and Node paths.
    if (shallow !== 'false' || prefix !== '' || !head) return null;
    if (git('rev-list', '--first-parent', '--max-parents=0', head) !== baseline) return null;
    const count = Number(git('rev-list', '--first-parent', '--count', head));
    if (!Number.isSafeInteger(count) || count < 1) return null;
    return `v${base[1]}.${base[2]}.${count - 1}`;
  } catch { return null; }
}
