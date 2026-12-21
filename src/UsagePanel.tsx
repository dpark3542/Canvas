import type { UsageReadout } from '../shared.ts';
import { Icon } from './Icon.tsx';

export function UsagePanel({ usage }: { usage: UsageReadout }) {
  return <div className="usage-panel" role="status" aria-label="Usage">
    <strong><a href="https://chatgpt.com/settings/usage?tab=overview" target="_blank" rel="noopener noreferrer">
      <span>Usage</span><Icon name="externalLink" size={12} />
    </a></strong>
    {!!usage.rows?.length && <table className="usage-table" aria-label="Usage limits">
      <tbody>{usage.rows.map(row => <tr key={row.label}>
        <th scope="row">{row.label}</th><td>{row.value}</td><td>{row.resets}</td>
      </tr>)}</tbody>
    </table>}
    {usage.status && <div>{usage.status}</div>}
  </div>;
}
