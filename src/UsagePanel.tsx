export function UsagePanel({ lines }: { lines: string[] }) {
  const windows: { window: string; used: string; resets: string }[] = [];
  const statuses: string[] = [];
  let manualReset: string | undefined;
  for (const line of lines) {
    const row = /^(.+?) (?:(\d+(?:\.\d+)?%) used|unavailable) · Reset (.+)$/.exec(line);
    if (row) windows.push({ window: row[1], used: row[2] ?? '—', resets: row[3] === 'unavailable' ? '—' : row[3] });
    else if (line.startsWith('Reset ')) manualReset = line.slice(6);
    else statuses.push(line);
  }
  return <div className="usage-panel" role="status" aria-label="Usage">
    <strong>Usage</strong>
    {!!windows.length && <table className="usage-table" aria-label="Usage limits">
      <thead><tr><th scope="col">Window</th><th scope="col">Used</th><th scope="col">Resets</th></tr></thead>
      <tbody>{windows.map(row => <tr key={row.window}>
        <th scope="row">{row.window}</th><td>{row.used}</td><td>{row.resets}</td>
      </tr>)}</tbody>
      {manualReset !== undefined && <tfoot><tr>
        <th scope="row">Manual reset</th><td colSpan={2}>{manualReset}</td>
      </tr></tfoot>}
    </table>}
    {statuses.map((line, index) => <div key={index}>{line}</div>)}
  </div>;
}
