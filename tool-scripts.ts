import { TOOL_RENDERING_MATCHES, TOOL_RENDERING_INPUTS, TOOL_RENDERING_OUTPUTS, TOOL_RENDERING_LANGUAGES, TOOL_RENDERING_ICONS, isToolIconPath, shellExecutableName, type ToolRenderingMatch, type ToolRenderingInput, type ToolRenderingOutput, type ToolRenderingLanguage } from './tool-rendering.ts';

export type ToolScriptRegistration = {
  id: string;
  match: ToolRenderingMatch;
  targets: readonly string[];
  script: string;
  icons?: Record<string,string>;
};
export type LoadedToolScript = ToolScriptRegistration & { source: string; revision: string; builtin?: boolean; iconVersions?: Record<string,string> };

export type ToolScriptContext = {
  name: string;
  target: string;
  phase: string;
  state: string;
  args: unknown;
  command?: string;
  facts?: Readonly<Record<string, unknown>>;
};
export type ToolScriptPresentation = {
  headline?: string;
  label?: string;
  hint?: string;
  icon?: string;
  input?: ToolRenderingInput;
  output?: ToolRenderingOutput;
  language?: ToolRenderingLanguage;
  log?: "cargo" | "rustc" | "compiler" | "pip";
};

const own = (value: object, key: string) => Object.hasOwn(value,key);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const choice = <T extends string>(choices: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (choices as readonly string[]).includes(value);
const scriptPath = (value: string) => value.length <= 240 && /^(?:[\w-]+\/)*[\w.-]+\.star$/.test(value) && !value.split('/').some(segment => segment === '.' || segment === '..');

export function toolScriptKey(match: ToolRenderingMatch, target: string) {
  return match + ':' + (match === 'shell' ? shellExecutableName(target) : target);
}
export function validateToolScriptRegistrations(value: unknown): ToolScriptRegistration[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid tool script registrations');
  const ids = new Set<string>(), keys = new Set<string>();
  return value.map(row => {
    if (!record(row) || Object.keys(row).some(key => !['id','match','target','targets','script','icons'].includes(key))) throw new Error('Invalid tool script registration');
    const {id,match,script,icons} = row;
    if (icons !== undefined && (!record(icons) || Object.keys(icons).length > 16 || Object.entries(icons).some(([key,path]) => !/^[\w-]{1,40}$/.test(key) || !isToolIconPath(path)))) throw new Error("Invalid icon assets");
    const targets = own(row,'target') && !own(row,'targets') ? [row.target] : !own(row,'target') ? row.targets : undefined;
    if (typeof id !== 'string' || !/^[\w-]{1,80}$/.test(id) || ids.has(id) ||
        !choice(TOOL_RENDERING_MATCHES,match) || typeof script !== 'string' || !scriptPath(script) ||
        !Array.isArray(targets) || !targets.length || targets.length > 100) throw new Error('Invalid tool script registration');
    const name = '[a-zA-Z0-9_][a-zA-Z0-9_.:-]*';
    const pattern = new RegExp(match === 'mcp' ? '^'+name+'/'+name+'$' : match === 'shell' ? '^[a-zA-Z0-9_][a-zA-Z0-9_.:+-]*$' : '^'+name+'$');
    for (const target of targets) {
      if (typeof target !== 'string' || target.length > 160 || !pattern.test(target)) throw new Error('Invalid tool target');
      const key = toolScriptKey(match,target);
      if (keys.has(key)) throw new Error('Duplicate tool target');
      keys.add(key);
    }
    ids.add(id);
    return {id,match,targets,script,...(icons ? {icons: icons as Record<string,string>} : {})};
  });
}
export function selectToolScript<T extends ToolScriptRegistration>(user: readonly T[], builtins: readonly T[], match: ToolRenderingMatch, target: string) {
  const key=toolScriptKey(match,target);
  return user.find(reg => reg.targets.some(alias=>toolScriptKey(reg.match,alias)===key)) ??
    builtins.find(reg => reg.targets.some(alias=>toolScriptKey(reg.match,alias)===key));
}
const safeLine=(value:unknown,max:number): value is string=>typeof value==='string' && value.length<=max && !/[\p{Cc}\p{Cf}]/u.test(value);
const segmenter = new Intl.Segmenter(undefined,{granularity:'grapheme'});
export function validateToolScriptPresentation(value: unknown): ToolScriptPresentation | undefined {
  if (value === null) return;
  if (!record(value) || Object.keys(value).some(key=>!['headline','label','hint','icon','input','output','language','log'].includes(key))) throw new Error('Invalid tool script presentation');
  const {headline,label,hint,icon,input,output,language,log}=value;
  if (headline!==undefined && (!safeLine(headline,512) || !headline.trim()) ||
      label!==undefined && !safeLine(label,160) || hint!==undefined && !safeLine(hint,512) ||
      icon!==undefined && !(choice(TOOL_RENDERING_ICONS,icon) || typeof icon === "string" && /^asset:[\w-]{1,40}$/.test(icon) || typeof icon==='string' && icon.length<=32 && /^(?=.*\p{Emoji_Presentation}|.*\p{Extended_Pictographic}|.*\u20e3)[\p{Emoji}\p{Emoji_Component}\p{Extended_Pictographic}]+$/u.test(icon) && [...segmenter.segment(icon)].length===1) ||
      input!==undefined && !choice(TOOL_RENDERING_INPUTS,input) ||
      output!==undefined && !choice(TOOL_RENDERING_OUTPUTS,output) ||
      language!==undefined && !choice(TOOL_RENDERING_LANGUAGES,language) || log!==undefined && !choice(["cargo","rustc","compiler","pip"] as const,log)) throw new Error('Invalid tool script presentation');
  return {headline,label,hint,icon,input,output,language,log} as ToolScriptPresentation;
}

export type ResolvedToolRendering = ToolScriptPresentation & { id:string; iconVersion?:string };
export type ToolScriptResolver = (script:LoadedToolScript, context:ToolScriptContext)=>ToolScriptPresentation|undefined;
