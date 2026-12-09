import { useState } from 'react';

export { isWorkspaceVideoPath } from '../workspace-video.ts';

export function WorkspaceVideo({ thread, path, title }: { thread: string; path: string; title?: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="image-unavailable" title="Video not available in this workspace">{title || 'Video unavailable'}</span>;
  const query = new URLSearchParams({ session: thread, path });
  return <video
    src={`/api/chat-video?${query}`}
    aria-label={title || 'Workspace video'}
    title={title || undefined}
    controls
    playsInline
    preload="metadata"
    onError={() => setFailed(true)}
    style={{ display: 'block', maxWidth: '100%', maxHeight: '60vh', borderRadius: 8, background: 'black' }}
  />;
}
