import { BUILT_IN_TOOL_RENDERING_RULES, type ToolRenderingRule } from '../tool-rendering.ts';
import { ToolIcon } from './ToolActivity.tsx';
import './tool-rendering-settings.css';

const builtIns = [
  { target: 'File reads', icon: 'file' }, { target: 'File edits', icon: 'edit' },
  { target: 'Directory listing', icon: 'folder' }, { target: 'Git', icon: 'git' },
  { target: 'Python', icon: 'python' }, { target: 'Node.js', icon: 'node' }, { target: 'npm / npx', icon: 'npm' },
  { target: 'Rust', icon: 'rust' }, { target: 'C++', icon: 'cpp' }, { target: 'Java', icon: 'java' }, { target: 'Sleep', icon: 'sleep' },
  ...BUILT_IN_TOOL_RENDERING_RULES,
];
const category = { shell: 'Shell', native: 'Native', mcp: 'MCP' } as const;

export function ToolRenderingSettings({ rules }: { rules: readonly ToolRenderingRule[] }) {
  return <ul className="tool-rendering-rule-list" aria-label="Tool rendering rules">
    {builtIns.map(rule => <li key={rule.target} className="tool-rendering-rule-row">
      <ToolIcon kind="tool" customIcon={rule.icon} />
      <span>{rule.target}</span>
      <span className="tool-rendering-rule-source">Built-in</span>
    </li>)}
    {rules.map(rule => <li key={rule.id} className="tool-rendering-rule-row">
      <ToolIcon kind="tool" customIcon={rule.icon} rule={rule} />
      <span>{rule.target}</span>
      <span className="tool-rendering-rule-source">{category[rule.match]} · Custom</span>
    </li>)}
  </ul>;
}
