import { useEffect, useState } from 'react';
import { Icon } from './Icon.tsx';

export type ReconnectState = { kind: 'waiting'; at: number } | { kind: 'attempting' } | { kind: 'auth' };

function RetryCountdown({ at }: { at: number }) {
  const remaining = () => Math.max(0, Math.ceil((at - Date.now()) / 1000));
  const [seconds, setSeconds] = useState(remaining);
  useEffect(() => {
    const tick = () => setSeconds(remaining());
    tick();
    const clock = setInterval(tick, 125);
    return () => clearInterval(clock);
  }, [at]);
  return seconds > 0 ? <>Retry in {seconds}s</> : <>Reconnecting…</>;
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
