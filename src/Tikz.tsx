import { CopyButton } from './CopyButton.tsx';
import { useEffect, useState } from 'react';
import type { CustomRendererProps } from 'streamdown';

// Serialize this tab's render requests, so multiple diagrams in the same
// reply don't fight over the server's small worker limit.
let pending = Promise.resolve();

export function Tikz({ code, isIncomplete }: CustomRendererProps) {
  const [result, setResult] = useState<{ code: string; image?: string }>();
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
        if (!response.ok) throw new Error();
        const { image } = await response.json();
        if (typeof image !== 'string') throw new Error();
        if (!controller.signal.aborted) setResult({ code, image });
      } catch {
        if (!controller.signal.aborted) setResult({ code });
      }
    });
    return () => controller.abort();
  }, [code, isIncomplete]);
  const ready = !isIncomplete && result?.code === code;
  return <figure className="tikz-diagram">
    <CopyButton text={code} label="Copy TikZ source" className="block-copy" disabled={isIncomplete} />
    {ready && result.image
      ? <img src={`data:image/svg+xml;base64,${result.image}`} alt="TikZ diagram" />
      : <pre>{ready && <span role="status">Couldn’t render TikZ.{'\n'}</span>}<code>{code}</code></pre>}
  </figure>;
}
