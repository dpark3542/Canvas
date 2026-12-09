export function isWorkspaceVideoPath(path: string) {
  return path.length > 0 && path.length <= 4096 && !/[\0?#:]/.test(path) &&
    !/^[\\/]/.test(path) && !path.split(/[\\/]/).includes('..') && /\.(?:mp4|webm)$/i.test(path);
}
