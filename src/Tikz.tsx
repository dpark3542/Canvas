import { CopyButton } from './CopyButton.tsx';
import { useEffect, useState } from 'react';
import type { CustomRendererProps } from 'streamdown';

// Serialize this tab's render requests, so multiple diagrams in the same
// reply don't fight over the server's small worker limit.
let pending = Promise.resolve();

type Result = { code: string; image?: string; error?: string };

export function Tikz({ code, isIncomplete }: CustomRendererProps) {
  const [result, setResult] = useState<Result>();
  const [loadedImage, setLoadedImage] = useState<string>();
  useEffect(() => {
    if (isIncomplete) return;
    const controller = new AbortController();
    pending = pending.then(async () => {
      if (controller.signal.aborted) return;
      try {
        const response = await fetch('/api/tikz', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
          body: JSON.stringify({ source: code }),
          signal: controller.signal,
        });
        const { image, error } = await response.json();
        if (!response.ok || typeof image !== 'string' || !image) {
          throw new Error(typeof error === 'string' && error ? error : 'TikZ renderer returned no image.');
        }
        if (!controller.signal.aborted) setResult({ code, image });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ code, error: error instanceof Error ? error.message : 'TikZ request failed.' });
      }
    });
    return () => controller.abort();
  }, [code, isIncomplete]);
  const ready = !isIncomplete && result?.code === code;
  const imageFailed = () => setResult(current => current === result ? { code, error: 'The browser could not decode the TikZ SVG.' } : current);
  return <figure className="tikz-diagram">
    <CopyButton text={code} label="Copy TikZ source" className="block-copy" disabled={isIncomplete} />
    {ready && result.error ? <pre><span role="status">Couldn’t render TikZ. {result.error}{'\n'}</span><code>{code}</code></pre> : <>
      {ready && result.image && <img src={`data:image/svg+xml;base64,${result.image}`} alt="TikZ diagram" onError={imageFailed}
        style={{ display: loadedImage === result.image ? undefined : 'none' }}
        onLoad={event => { if (!event.currentTarget.naturalWidth || !event.currentTarget.naturalHeight) imageFailed(); else setLoadedImage(result.image); }} />}
      {(!ready || !result.image || loadedImage !== result.image) && <div className="mermaid-loading" role="status" data-selection-ignore><span className="update-spinner" aria-hidden="true" />Loading diagram…</div>}
    </>}
  </figure>;
}
