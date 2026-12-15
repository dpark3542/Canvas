// Construct only VS Code workspace links. Raw URI schemes in model output are
// never forwarded, and relative references cannot leave the chat directory.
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
  const folder = pathBody.endsWith('/');
  if (!pathBody || pathBody.startsWith('//') || /[:#?]/.test(pathBody) || (folder && position)) return;
  const parts = pathBody.replace(/\/+$/, '').split('/');
  const leaf = parts.at(-1);
  if ((!folder && (!leaf || leaf === '.')) || parts.includes('..')) return;
  if (windows && parts.some(part => part && part !== '.' &&
    (/[<>"|*]|[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i.test(part)))) return;
  const root = cwd.replace(/\/+$/, '');
  const clean = parts.filter(part => part && part !== '.').join('/');
  const absolute = pathBody.startsWith('/') ? drive + '/' + clean : root + '/' + clean;
  const fold = (value: string) => windows ? value.toLowerCase() : value;
  const canonicalRoot = fold(root);
  const canonicalPath = fold(absolute.replace(/\/+$/, ''));
  if ((!canonicalPath.startsWith(canonicalRoot + '/') && !(folder && canonicalPath === canonicalRoot)) ||
      (windows && !/^[a-z]:\//i.test(absolute))) return;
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
