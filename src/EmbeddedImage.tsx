import { useState } from 'react';

// The same box exists throughout pending, loading, success and failure.
// No image bytes are fetched for placeholders with an incomplete destination.
export function EmbeddedImage({ src, alt, title, eager = false, className = 'embedded-image', failure = 'Image could not be loaded.' }: {
  src?: string; alt: string; title?: string; eager?: boolean; className?: string; failure?: string;
}) {
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [failedSrc, setFailedSrc] = useState<string>();
  const state = src && failedSrc === src ? 'failed' : src && loadedSrc === src ? 'loaded' : 'loading';
  return <span className="embedded-image-block" data-image-label={alt || title} data-image-state={state}>
    {state === 'failed'
      ? <span className="image-unavailable" title={alt || title}>{failure}</span>
      : src && <img key={src} className={className} src={src} alt={alt} title={title} referrerPolicy="no-referrer" decoding="async" loading={eager ? 'eager' : 'lazy'}
          ref={node => { if (node?.complete && node.naturalWidth) setLoadedSrc(src); }}
          onLoad={() => setLoadedSrc(src)} onError={() => setFailedSrc(src)} />}
    {state === 'loading' && <span className="image-loading" role="status" data-selection-ignore><span className="update-spinner" aria-hidden="true" />Loading image…</span>}
  </span>;
}
