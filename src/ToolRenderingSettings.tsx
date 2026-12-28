import type { LoadedToolScript } from '../tool-scripts.ts';
import { ToolIcon } from './ToolActivity.tsx';
import './tool-rendering-settings.css';

const category = { shell: 'Shell', native: 'Native', mcp: 'MCP' } as const;
export function ToolRenderingSettings({rules}:{rules:readonly LoadedToolScript[]}) {
  return <ul className="tool-rendering-rule-list" aria-label="Tool rendering rules">
    {rules.map(rule=><li key={rule.id} className="tool-rendering-rule-row">
      <ToolIcon kind="tool" customIcon={rule.icons && Object.keys(rule.icons)[0] ? "asset:"+Object.keys(rule.icons)[0] : undefined} rule={{id:rule.id, iconVersion:rule.icons ? rule.iconVersions?.[Object.keys(rule.icons)[0]] : undefined}} />
      <span>{rule.targets.join(', ')}</span>
      <span className="tool-rendering-rule-source">{category[rule.match]} · {rule.builtin?'Built-in':'Custom'}</span>
    </li>)}
  </ul>;
}
