import { useEffect, useId, useState } from 'react';
import {
  BUILT_IN_TOOL_RENDERING_RULES, TOOL_RENDERING_ICONS, TOOL_RENDERING_LANGUAGES,
  TOOL_RENDERING_MATCHES, TOOL_RENDERING_INPUTS, TOOL_RENDERING_OUTPUTS,
  validateToolRenderingRules, type ToolRenderingRule,
} from '../tool-rendering.ts';
import { Icon } from './Icon.tsx';
import { ToolIcon } from './ToolActivity.tsx';
import './tool-rendering-settings.css';

const category: Record<ToolRenderingRule['match'], string> = { shell: 'Shell executable', native: 'Native tool', mcp: 'MCP tool' };
const labels: Record<string, string> = {
  auto: 'Auto', text: 'Text', json: 'JSON', python: 'Python', code: 'Code',
  'numbered-lines': 'Numbered source', 'search-results': 'Search matches', 'git-status': 'Git status', 'git-diff': 'Git diff',
};
const sameMatch = (a: ToolRenderingRule, b: ToolRenderingRule) => a.match === b.match && (a.match === 'shell' ? a.target.toLowerCase().replace(/\.exe$/, '') === b.target.toLowerCase().replace(/\.exe$/, '') : a.target === b.target);
const newRule = (): ToolRenderingRule => ({ id: crypto.randomUUID(), match: 'shell', target: '', icon: '', headline: '', input: 'auto', output: 'auto' });
const compare = (rule: ToolRenderingRule | undefined) => rule && JSON.stringify({
  match: rule.match, target: rule.target, icon: rule.icon || '', headline: rule.headline || '',
  input: rule.input || 'auto', output: rule.output || 'auto', language: rule.language || '',
});

export function ToolRenderingSettings({ rules, save }: {
  rules: readonly ToolRenderingRule[]; save: (operation: { type: 'save'; rule: ToolRenderingRule } | { type: 'remove'; id: string }) => Promise<void>;
}) {
  const builtIns = BUILT_IN_TOOL_RENDERING_RULES;
  const [selected, setSelected] = useState<string | undefined>(() => rules[0]?.id ?? builtIns[0]?.id);
  const [draft, setDraft] = useState<ToolRenderingRule | undefined>(() => ({ ...(rules[0] ?? builtIns[0]) }) as ToolRenderingRule);
  const [base, setBase] = useState(() => compare(rules[0] ?? builtIns[0]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const iconList = useId();
  const saved = rules.find(rule => rule.id === selected);
  const original = saved ?? builtIns.find(rule => rule.id === selected);
  const editingNew = !!draft && !original;
  const dirty = !!draft && (editingNew ? !!(draft.target.trim() || draft.icon || draft.headline || draft.input !== 'auto' || draft.output !== 'auto' || draft.language) : compare(draft) !== base);
  const entries = [...rules, ...builtIns.filter(builtIn => !rules.some(rule => sameMatch(rule, builtIn)))];

  // External saves update a clean form, never overwrite an unsaved edit.
  useEffect(() => {
    if (!dirty && original && !busy && base !== compare(original)) { setDraft({ ...original }); setBase(compare(original)); }
  }, [original, dirty, busy, base]);

  function select(rule: ToolRenderingRule) {
    setDraft({ ...rule }); setBase(compare(rule)); setSelected(rule.id); setError('');
  }
  function add() {
    const rule = newRule();
    setDraft(rule); setBase(undefined); setSelected(rule.id); setError('');
  }
  function change<K extends keyof ToolRenderingRule>(key: K, value: ToolRenderingRule[K]) {
    setDraft(current => current ? { ...current, [key]: value } : current);
    setError('');
  }
  async function persist() {
    if (!draft || busy) return;
    setBusy(true); setError('');
    try {
      // Built-in rules stay immutable; saving creates a custom override.
      // Existing custom rules keep their IDs and only the selected one changes.
      const candidate = { ...draft, target: draft.target.trim(), icon: draft.icon?.trim() || undefined,
        headline: draft.headline?.trim() || undefined, language: draft.language || undefined,
        id: saved?.id ?? (editingNew ? draft.id : crypto.randomUUID()) };
      const next = validateToolRenderingRules([...rules.filter(rule => rule.id !== saved?.id), candidate]);
      const chosen = next.find(rule => rule.id === candidate.id)!;
      await save({ type: 'save', rule: chosen });
      select(chosen);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  async function remove(rule: ToolRenderingRule) {
    if (busy) return;
    setBusy(true); setError('');
    try {
      const next = rules.filter(item => item.id !== rule.id);
      await save({ type: 'remove', id: rule.id });
      if (rule.id === selected) {
        const replacement = next[0] ?? builtIns.find(item => sameMatch(item, rule)) ?? builtIns[0];
        if (replacement) select(replacement); else add();
      }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  return <div className="tool-rendering-settings">
    <div className="tool-rendering-rule-list">
      <div className="tool-rendering-list-head"><strong>Rules</strong><button className="icon-button" type="button" title="New rule" aria-label="New rule" disabled={busy} onClick={add}><Icon name="plus" size={17} /></button></div>
      {entries.map(rule => {
        const builtIn = !rules.some(item => item.id === rule.id);
        const current = rule.id === selected;
        return <div key={rule.id} className={`tool-rendering-rule-row${current ? ' selected' : ''}`}>
          <button type="button" className="tool-rendering-rule-select" aria-pressed={current} onClick={() => select(rule)} disabled={busy}>
            <ToolIcon kind="tool" customIcon={rule.icon} />
            <span>{rule.target}</span>{builtIn && <span className="tool-rendering-built-in">Built-in</span>}
          </button>
          {!builtIn && <button type="button" className="icon-button" title="Delete rule" aria-label={`Delete rule ${rule.target}`} disabled={busy} onClick={() => { void remove(rule); }}><Icon name="trash" size={15} /></button>}
        </div>;
      })}
      {editingNew && <button type="button" className="tool-rendering-rule-select selected" aria-pressed disabled>New rule</button>}
    </div>
    {draft && <form className="tool-rendering-form" data-tool-rendering-dirty={dirty || busy} onSubmit={event => { event.preventDefault(); void persist(); }}>
      <div className="tool-rendering-fields">
        <label>Match<select aria-label="Match" value={draft.match} disabled={busy} onChange={event => change('match', event.target.value as ToolRenderingRule['match'])}>
          {TOOL_RENDERING_MATCHES.map(value => <option key={value} value={value}>{category[value]}</option>)}
        </select></label>
        <label>Target<input value={draft.target} placeholder={draft.match === 'shell' ? 'jq' : draft.match === 'native' ? 'sleep' : 'server/tool'} maxLength={160} required disabled={busy} onChange={event => change('target', event.target.value)} /></label>
        <label>Icon<div className="tool-rendering-icon-field"><ToolIcon kind="tool" customIcon={draft.icon} /><input list={iconList} aria-label="Icon" value={draft.icon ?? ''} placeholder="Auto" disabled={busy} maxLength={32} onChange={event => change('icon', event.target.value)} /></div>
          <datalist id={iconList}>{TOOL_RENDERING_ICONS.map(icon => <option key={icon} value={icon} />)}<option value="💤" /></datalist>
        </label>
        <label>Headline<input value={draft.headline ?? ''} placeholder="{phase} {target}" maxLength={160} disabled={busy} onChange={event => change('headline', event.target.value)} /></label>
        <label>Input<select aria-label="Input" value={draft.input ?? 'auto'} disabled={busy} onChange={event => change('input', event.target.value as ToolRenderingRule['input'])}>{TOOL_RENDERING_INPUTS.map(value => <option key={value} value={value}>{labels[value] ?? value}</option>)}</select></label>
        <label>Output<select aria-label="Output" value={draft.output ?? 'auto'} disabled={busy} onChange={event => change('output', event.target.value as ToolRenderingRule['output'])}>{TOOL_RENDERING_OUTPUTS.map(value => <option key={value} value={value}>{labels[value] ?? value}</option>)}</select></label>
        <label>Language<select aria-label="Language" value={draft.language ?? ''} disabled={busy} onChange={event => change('language', (event.target.value || undefined) as ToolRenderingRule['language'])}><option value="">Auto</option>{TOOL_RENDERING_LANGUAGES.map(value => <option key={value} value={value}>{labels[value] ?? value}</option>)}</select></label>
      </div>
      {error && <p className="dialog-error" role="alert">{error}</p>}
      <div className="tool-rendering-actions"><button type="submit" className="primary" disabled={busy || !dirty || !draft.target.trim()}>{busy ? 'Saving…' : 'Save'}</button></div>
    </form>}
  </div>;
}
