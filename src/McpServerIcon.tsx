import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from './Icon.tsx';

type Sources = { sessionId?: string; overrides?: Record<string, string>; requests: Map<string, Promise<string | null>> };
const McpIcons = createContext<Sources | undefined>(undefined);

export function McpIconScope({ sessionId, overrides, children }: { sessionId?: string; overrides?: Record<string, string>; children: ReactNode }) {
  const requests = useMemo(() => new Map<string, Promise<string | null>>(), [sessionId]);
  const scope = useMemo<Sources>(() => ({ sessionId, requests, overrides }), [sessionId, requests, overrides]);
  return <McpIcons.Provider value={scope}>{children}</McpIcons.Provider>;
}

export function McpServerIcon({ server, size = 16 }: { server: string; size?: number }) {
  const scope = useContext(McpIcons);
  const [asset, setAsset] = useState<{ sessionId: string; server: string; src: string }>();
  const { sessionId, requests } = scope ?? {};
  useEffect(() => {
    if (!sessionId || !requests) return;
    let ignore = false;
    let request = requests.get(server);
    if (!request) {
      request = fetch('/api/mcp-icon?' + new URLSearchParams({ session: sessionId, server }))
        .then(async response => {
          if (!response.ok) { requests.delete(server); return null; }
          const { src } = await response.json();
          return typeof src === 'string' ? src : null;
        }).catch(() => { requests.delete(server); return null; });
      requests.set(server, request);
    }
    void request.then(src => { if (!ignore && src) setAsset({ sessionId, server, src }); });
    return () => { ignore = true; };
  }, [sessionId, requests, server]);
  const src = asset?.sessionId === sessionId && asset?.server === server ? asset.src : undefined;
  const custom = scope?.overrides && Object.hasOwn(scope.overrides, server) ? scope.overrides[server] : undefined;
  return <McpIconImage custom={custom} src={src} size={size} />;
}

export function McpIconImage({ custom, src, size = 16 }: { custom?: string; src?: string | null; size?: number }) {
  const [failed, setFailed] = useState<string>();
  const [advertisedFailed, setAdvertisedFailed] = useState<string>();
  const fromOverride = !!custom && failed !== custom;
  const selected = fromOverride ? custom : src && src !== advertisedFailed ? src : undefined;
  return selected
    ? <img className="mcp-server-icon" src={selected} width={size} height={size} alt="" decoding="async" referrerPolicy="no-referrer" onError={() => (fromOverride ? setFailed : setAdvertisedFailed)(selected)} />
    : <Icon name="tool" size={size} />;
}
