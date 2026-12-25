import { readdir, lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { BUILT_IN_TOOL_RENDERING_RULES, isBuiltinCompilerExecutable, validateToolRenderingRules, type ToolRenderingRule } from '../tool-rendering.ts';

// Bundled recognizers are code, not overridable rules in this directory.
const builtinShell = /^(?:cat|nl|sed|head|tail|get-content|rg|grep|ls|get-childitem|gci|dir|git|sleep|start-sleep|python(?:3(?:\.\d+)?)?|py|sqlite3?|java|javac|jshell|jar|javap|javadoc|perl|echo|printf|tee|set-content|add-content|out-file|tee-object)$/i;
const builtinNative = new Set(['sleep', 'clock.sleep', 'read', 'search', 'grep', 'find', 'list', 'ls', 'edit', 'write', 'bash', 'powershell', 'commandExecution']);
const maxSize = 8_192;
export async function readToolRenderingFiles(directory: string, existing: readonly ToolRenderingRule[], previous?: string) {
  const entries = await readdir(directory, { withFileTypes: true })
    .catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' ? [] : undefined);
  if (!entries) return; // Filesystem access can fail transiently; retain the current rules.
  const files = entries.filter(entry => entry.isFile() && /^[\w.-]+\.json$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en')).slice(0, 100);
  const versions = await Promise.all(files.map(async ({ name }) => {
    const info = await lstat(join(directory, name), { bigint: true }).catch(() => undefined);
    if (!info?.isFile()) return;
    return [name, info.ino.toString(), info.mtimeNs.toString(), info.ctimeNs.toString(), info.size.toString()];
  }));
  if (versions.some(version => !version)) return; // Retry a rename or removal that raced this scan.
  const fingerprint = JSON.stringify([versions, existing]);
  if (fingerprint === previous) return;
  const candidates: Array<{ name: string; rule: ToolRenderingRule }> = [];
  for (const entry of files) {
    try {
      const file = await open(join(directory, entry.name), 'r');
      let text: string;
      try {
        const { size } = await file.stat();
        if (size > maxSize) throw new Error('File too large');
        const buffer = Buffer.alloc(maxSize + 1);
        const { bytesRead } = await file.read(buffer);
        if (bytesRead > maxSize) throw new Error('File too large');
        text = buffer.toString('utf8', 0, bytesRead);
      } finally { await file.close(); }
      const rule = validateToolRenderingRules([JSON.parse(text)])[0];
      if (rule.id.startsWith('builtin-') ||
          rule.match === 'shell' && (builtinShell.test(rule.target.replace(/\.exe$/i, '')) || isBuiltinCompilerExecutable(rule.target) ||
            BUILT_IN_TOOL_RENDERING_RULES.some(builtin => builtin.target === rule.target.toLowerCase().replace(/\.exe$/i, ''))) ||
          rule.match === 'native' && builtinNative.has(rule.target)) throw new Error('Matches built-in rendering');
      // An added file cannot replace a saved rule or another file's match.
      validateToolRenderingRules([...existing, rule]);
      candidates.push({ name: entry.name, rule });
    } catch {
      console.warn('Skipped invalid or conflicting tool-rendering rule:', entry.name);
    }
  }
  // No filename or load order can make a duplicate override another file.
  const rules = candidates.flatMap(candidate => {
    try {
      for (const other of candidates) {
        if (other !== candidate) validateToolRenderingRules([candidate.rule, other.rule]);
      }
      return [candidate.rule];
    } catch {
      console.warn('Skipped conflicting tool-rendering rule:', candidate.name);
      return [];
    }
  }).slice(0, Math.max(0, 100 - existing.length));
  return { rules, fingerprint };
}
