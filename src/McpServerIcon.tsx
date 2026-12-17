import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from './Icon.tsx';

type ServerDetails = { src: string | null; toolTitles?: Record<string, string> };
type Sources = { sessionId?: string; overrides?: Record<string, string>; requests: Map<string, Promise<ServerDetails | null>> };
const McpIcons = createContext<Sources | undefined>(undefined);

export function McpIconScope({ sessionId, overrides, children }: { sessionId?: string; overrides?: Record<string, string>; children: ReactNode }) {
  const requests = useMemo(() => new Map<string, Promise<ServerDetails | null>>(), [sessionId]);
  const scope = useMemo<Sources>(() => ({ sessionId, requests, overrides }), [sessionId, requests, overrides]);
  return <McpIcons.Provider value={scope}>{children}</McpIcons.Provider>;
}

function useMcpServerDetails(server?: string) {
  const scope = useContext(McpIcons);
  const [asset, setAsset] = useState<{ sessionId: string; server: string; details: ServerDetails }>();
  const { sessionId, requests } = scope ?? {};
  useEffect(() => {
    if (!sessionId || !requests || !server) return;
    let ignore = false;
    let request = requests.get(server);
    if (!request) {
      request = fetch('/api/mcp-icon?' + new URLSearchParams({ session: sessionId, server }))
        .then(async response => {
          if (!response.ok) { requests.delete(server); return null; }
          return await response.json() as ServerDetails;
        }).catch(() => { requests.delete(server); return null; });
      requests.set(server, request);
    }
    void request.then(details => { if (!ignore && details) setAsset({ sessionId, server, details }); });
    return () => { ignore = true; };
  }, [sessionId, requests, server]);
  return asset?.sessionId === sessionId && asset?.server === server ? asset?.details : undefined;
}

export function useMcpToolTitle(server: string | undefined, name: string) {
  const details = useMcpServerDetails(server);
  if (!server) return undefined;
  const operation = name.startsWith(server + '.') ? name.slice(server.length + 1) : name;
  const titles = details?.toolTitles;
  return titles && Object.hasOwn(titles, operation) ? titles[operation]
    : operation.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().replace(/^./, first => first.toUpperCase()) || operation;
}

export function McpServerIcon({ server, size = 16 }: { server: string; size?: number }) {
  const scope = useContext(McpIcons);
  const details = useMcpServerDetails(server);
  const custom = scope?.overrides && Object.hasOwn(scope.overrides, server) ? scope.overrides[server] : undefined;
  return <McpIconImage custom={custom} src={details?.src} size={size} />;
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
