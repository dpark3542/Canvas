import { createContext, useContext, type ReactNode } from 'react';
import type { ToolRenderingRule } from '../tool-rendering.ts';

const Rules = createContext<readonly ToolRenderingRule[]>([]);
export function ToolRenderingScope({ rules, children }: { rules: readonly ToolRenderingRule[]; children: ReactNode }) {
  return <Rules.Provider value={rules}>{children}</Rules.Provider>;
}

export function useToolRenderingRules() { return useContext(Rules); }
