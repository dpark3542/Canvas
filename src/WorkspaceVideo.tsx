import { useState } from 'react';

export { isWorkspaceVideoPath } from '../workspace-video.ts';

export function WorkspaceVideo({ thread, path, title }: { thread: string; path: string; title?: string }) {
  const query = new URLSearchParams({ session: thread, path });
  return <EmbeddedVideo src={`/api/chat-video?${query}`} title={title} workspace />;
}

export function EmbeddedVideo({ src, title, workspace = false }: { src: string; title?: string; workspace?: boolean }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <span className="image-unavailable" title={workspace ? 'Video not available in this workspace' : 'Video could not be loaded'}>{title || 'Video unavailable'}</span>;
  return <span className="embedded-video-block"><video
    src={src}
    aria-label={title || (workspace ? 'Workspace video' : 'Video')}
    title={title || undefined}
    controls
    playsInline
    preload="metadata"
    onError={() => setFailed(true)}
    style={{ display: 'block', maxWidth: '100%', maxHeight: '60vh', borderRadius: 8, background: 'black' }}
  /></span>;
}
