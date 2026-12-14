import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from './Icon.tsx';

type Sources = { sessionId: string; requests: Map<string, Promise<string | null>> };
const McpIcons = createContext<Sources | undefined>(undefined);

export function McpIconScope({ sessionId, children }: { sessionId?: string; children: ReactNode }) {
  const scope = useMemo<Sources | undefined>(() => sessionId ? { sessionId, requests: new Map() } : undefined, [sessionId]);
  return <McpIcons.Provider value={scope}>{children}</McpIcons.Provider>;
}

export function McpServerIcon({ server, size = 16 }: { server: string; size?: number }) {
  const scope = useContext(McpIcons);
  const [asset, setAsset] = useState<{ scope: Sources; server: string; src: string }>();
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!scope) return;
    let ignore = false;
    let request = scope.requests.get(server);
    if (!request) {
      request = fetch('/api/mcp-icon?' + new URLSearchParams({ session: scope.sessionId, server }))
        .then(async response => {
          if (!response.ok) { scope.requests.delete(server); return null; }
          const { src } = await response.json();
          return typeof src === 'string' ? src : null;
        }).catch(() => { scope.requests.delete(server); return null; });
      scope.requests.set(server, request);
    }
    void request.then(src => { if (!ignore && src) setAsset({ scope, server, src }); });
    return () => { ignore = true; };
  }, [scope, server]);
  const src = asset?.scope === scope && asset?.server === server ? asset.src : undefined;
  return src && failed !== src
    ? <img className="mcp-server-icon" src={src} width={size} height={size} alt="" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
    : <Icon name="tool" size={size} />;
}
