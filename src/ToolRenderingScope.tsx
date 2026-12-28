import { createContext, useContext, type ReactNode } from 'react';
import type { LoadedToolScript } from '../tool-scripts.ts';

const Rules = createContext<readonly LoadedToolScript[]>([]);
export function ToolRenderingScope({ rules, children }: { rules: readonly LoadedToolScript[]; children: ReactNode }) {
  return <Rules.Provider value={rules}>{children}</Rules.Provider>;
}

export function useToolRenderingRules() { return useContext(Rules); }
