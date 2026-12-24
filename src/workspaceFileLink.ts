// Construct only VS Code local/SSH links. Raw URI schemes in model output are
// never forwarded. The chat cwd resolves relative paths, not file visibility.
export function workspaceFileLink(destination: string, cwd: string, sshHost = ''): string | undefined {
  if (!destination || destination.length > 4096) return;
  try { destination = decodeURIComponent(destination); } catch { return; }
  if (/[\x00-\x1f\x7f]/.test(destination)) return;
  const windows = /^[a-z]:[\\/]/i.test(cwd);
  if (!windows && !cwd.startsWith('/')) return;
  if (windows) {
    cwd = cwd.replaceAll('\\', '/');
    destination = destination.replaceAll('\\', '/');
    if (/^\/[a-z]:\//i.test(destination)) destination = destination.slice(1);
  } else if (destination.includes('\\')) return;
  // Codex uses path:line[:column]; GitHub-style line fragments are also
  // accepted on local paths, never on web URLs.
  const position = destination.match(/(?::([1-9]\d*)(?::([1-9]\d*))?|#L([1-9]\d*))$/);
  const path = position ? destination.slice(0, -position[0].length) : destination;
  const drive = windows && /^[a-z]:\//i.test(path) ? path.slice(0, 2) : '';
  const pathBody = path.slice(drive.length);
  if (!pathBody || pathBody.startsWith('//') || /[:#?]/.test(pathBody)) return;
  const parts = pathBody.split('/');
  const leaf = parts.at(-1);
  const folder = !leaf || leaf === '.' || leaf === '..';
  if (folder && position) return;
  if (windows && parts.some(part => part && part !== '.' && part !== '..' &&
    (/[<>"|*]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i.test(part)))) return;
  // Resolve the destination lexically without touching the filesystem. Absolute
  // paths retain their own root (including another Windows drive); relative
  // paths may ascend from the chat cwd, but never above the filesystem root.
  const rooted = pathBody.startsWith('/');
  const volume = windows ? drive || cwd.slice(0, 2) : '';
  const base = rooted ? [] : cwd.slice(windows ? 2 : 0).split('/');
  const segments: string[] = [];
  for (const part of [...base, ...parts]) {
    if (!part || part === '.') continue;
    if (part === '..') segments.pop();
    else segments.push(part);
  }
  const absolute = volume + '/' + segments.join('/');
  const line = position?.[1] ?? position?.[3];
  const column = position?.[2];
  if ([line, column].some(value => value !== undefined && +value > 2147483647)) return;
  const encoded = absolute.split('/').map((part, index) => windows && !index ? part : encodeURIComponent(part)).join('/');
  const targetPath = folder && !encoded.endsWith('/') ? encoded + '/' : encoded;
  const columnSuffix = column ? ':' + column : '';
  if (sshHost) {
    if (!validVSCodeSSHHost(sshHost)) return;
    // Remote links without a line open as folders. Use line 1 for files.
    const position = folder ? '' : ':' + (line ?? '1') + columnSuffix;
    return `vscode://vscode-remote/ssh-remote+${sshHost}${windows ? '/' : ''}${targetPath}${position}`;
  }
  return `vscode://file${windows ? '/' : ''}${targetPath}${line ? ':' + line : ''}${columnSuffix}`;
}

export const vscodeSSHHostKey = 'canvas.vscode-ssh-host';
export function validVSCodeSSHHost(value: string): boolean {
  return value.trim() === value && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/.test(value);
}
export function loadVSCodeSSHHost(): string {
  try {
    const value = localStorage.getItem(vscodeSSHHostKey) ?? '';
    return validVSCodeSSHHost(value) ? value : '';
  } catch { return ''; }
}
