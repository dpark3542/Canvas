import { useId, useState } from 'react';
import type { ApprovalDecision, ToolApproval } from '../approvals.ts';
import { Icon } from './Icon.tsx';
import './tool-approval.css';

function patchPreview(value: unknown) {
  if (!value || typeof value !== 'object' || !('changes' in value) || !Array.isArray(value.changes)) return [];
  return value.changes.flatMap(change => change && typeof change === 'object' && typeof change.path === 'string'
    ? [{ path: change.path as string, diff: typeof change.diff === 'string' ? change.diff : undefined, move: typeof change.kind?.move_path === 'string' ? change.kind.move_path : undefined }]
    : []);
}

export function ToolApprovalCard({ approval, fileChange, disabled, onDecision }: {
  approval: ToolApproval; fileChange?: unknown; disabled: boolean; onDecision: (decision: ApprovalDecision) => Promise<unknown>;
}) {
  const heading = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const shell = approval.kind === 'command';
  const file = approval.kind === 'file';
  const patches = file ? patchPreview(fileChange) : [];
  const title = shell ? approval.command ? 'Run this command?' : approval.canAllow ? 'Allow this network request?' : 'Review this terminal request' : file ? 'Allow these file changes?' : 'Grant these permissions for this turn?';
  async function answer(decision: ApprovalDecision) {
    setPending(true); setError('');
    try { await onDecision(decision); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); setPending(false); }
  }
  return <section className="tool-approval-card" aria-labelledby={heading}>
    <div className="tool-approval-kind"><Icon name={shell ? 'terminal' : 'tool'} size={15} />{shell ? 'Terminal' : file ? 'Files' : 'Permissions'}</div>
    <h3 id={heading}>{title}</h3>
    {approval.command && <pre aria-label="Requested command">{approval.command}</pre>}
    {approval.cwd && <p><span>Working directory</span> <code>{approval.cwd}</code></p>}
    {approval.reason && <p><span>Reason</span> {approval.reason}</p>}
    {approval.details && <pre aria-label={file ? 'Requested write root' : 'Requested permissions'}>{approval.details}</pre>}
    {file && (patches.length
      ? <div className="tool-approval-patches">{patches.map(({ path, diff, move }, index) => <details key={index}>
        <summary><code>{path}{move ? ` → ${move}` : ''}</code></summary>
        {diff && <pre aria-label={`Proposed changes to ${path}`}>{diff}</pre>}
      </details>)}</div>
      : <p>Codex hasn’t supplied a file list for this request.</p>)}
    {!approval.canAllow && <p>No one-time approval is available for this request.</p>}
    {error && <p className="approval-error" role="alert">{error}</p>}
    <div className="tool-approval-actions">
      <button type="button" disabled={disabled || pending} onClick={() => { void answer('deny'); }}>Deny</button>
      {approval.canAllow && <button type="button" className="primary" disabled={disabled || pending} onClick={() => { void answer('allow'); }}>Allow once</button>}
    </div>
  </section>;
}
