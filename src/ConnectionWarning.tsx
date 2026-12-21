import { useEffect, useState } from 'react';
import { Icon } from './Icon.tsx';
import { formatDuration } from './duration.ts';

export type ReconnectState = { kind: 'waiting'; at: number } | { kind: 'attempting' } | { kind: 'auth' };

function RetryCountdown({ at }: { at: number }) {
  const [label, setLabel] = useState(() => formatDuration(Math.max(0, at - Date.now())));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const remaining = Math.max(0, at - Date.now());
      setLabel(formatDuration(remaining));
      // Update at the next whole-second boundary; the retry itself is
      // independently triggered by the connection scheduler at the deadline.
      if (remaining >= 1000) timer = setTimeout(tick, remaining % 1000 + 1);
    };
    tick();
    return () => clearTimeout(timer);
  }, [at]);
  return <>Retrying in {label}</>;
}

export function ConnectionWarning({ state }: { state: ReconnectState }) {
  return <div className="connection-warning" data-state={state.kind}>
    <Icon name="disconnected" size={15} />
    <strong>Disconnected<span className="connection-warning-name"> from Canvas</span></strong>
    <div className="connection-warning-text" aria-hidden={state.kind === 'waiting' || undefined}>
      {state.kind === 'waiting' ? <RetryCountdown key={state.at} at={state.at} /> :
        state.kind === 'attempting' ? 'Reconnecting…' : 'Open a new launch URL'}
    </div>
    <span className="sr-only" role="status">{state.kind === 'auth' ?
      'Disconnected from Canvas. Open the launch URL printed by Canvas.' :
      'Disconnected from Canvas. Retrying automatically.'}</span>
  </div>;
}
