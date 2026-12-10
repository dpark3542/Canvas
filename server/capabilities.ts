import { capabilityMentions, capabilitySelections, capabilityTokenEnd, capabilityToken, matchCapabilityMentions, reservedCapabilityName, validName, type Capability, type CapabilitySelection, type CapabilityTag } from '../capabilities.ts';
import type { CodexRpc } from './codex.ts';

type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue { return value && typeof value === 'object' ? value as RecordValue : {}; }
function objects(value: unknown): RecordValue[] { return Array.isArray(value) ? value.map(object) : []; }
function string(value: unknown) { return typeof value === 'string' ? value : ''; }

export async function listCapabilities(codex: CodexRpc, cwd: string): Promise<Capability[]> {
  const [skills, plugins] = await Promise.allSettled([
    codex.request('skills/list', { cwds: [cwd] }),
    codex.request('plugin/list', { cwds: [cwd], marketplaceKinds: ['local'] }),
  ]);
  if (skills.status === 'rejected' && plugins.status === 'rejected') throw new Error('Could not load skills or plugins from Codex.');
  const items = new Map<string, Capability>();
  if (skills.status === 'fulfilled') for (const entry of objects(object(skills.value).data)) {
    for (const skill of objects(entry.skills)) {
      const { name, path: id } = skill;
      if (skill.enabled !== true || !validName(name) || reservedCapabilityName(name) || typeof id !== 'string' || !id) continue;
      const info = object(skill.interface);
      items.set('skill:' + id, { id, kind: 'skill', name, label: string(info.displayName) || name, description: string(info.shortDescription) || string(skill.shortDescription) || string(skill.description) });
    }
  }
  if (plugins.status === 'fulfilled') for (const market of objects(object(plugins.value).marketplaces)) {
    for (const plugin of objects(market.plugins)) {
      const { name, id } = plugin;
      if (plugin.installed !== true || plugin.enabled !== true || !validName(name) || reservedCapabilityName(name) || typeof id !== 'string' || !/^[\w.-]+@[\w.-]+$/.test(id)) continue;
      const info = object(plugin.interface);
      items.set('plugin:' + id, { id, kind: 'plugin', name, label: string(info.displayName) || name, description: string(info.shortDescription) });
    }
  }
  return [...items.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const marker = 'canvas-capability:';
const empty = { tags: [], elements: [], inputs: [] };

export async function resolveCapabilities(codex: CodexRpc, cwd: string, message: string, requested?: CapabilitySelection[]) {
  const picks = capabilitySelections(requested, message);
  const mentions = capabilityMentions(message);
  if (!picks.length && !mentions.length) return empty;
  // If discovery isn't supported, ordinary prompts still reach Codex. Explicit
  // selections instead fail visibly, since silently dropping them is misleading.
  const catalog = await listCapabilities(codex, cwd).catch(error => { if (picks.length) throw error; return []; });
  const tags: CapabilityTag[] = picks.map(pick => {
    const known = catalog.find(item => item.kind === pick.kind && item.id === pick.id && item.name === pick.name);
    if (!known) throw new Error(`${capabilityToken(pick.name)} is no longer available in Codex. Remove it or pick it again.`);
    return { ...pick, label: known.label };
  });
  tags.push(...matchCapabilityMentions(mentions, catalog, picks));
  tags.sort((a, b) => a.start - b.start);
  const elements = tags.map(tag => {
    const start = Buffer.byteLength(message.slice(0, tag.start));
    return { byteRange: { start, end: start + Buffer.byteLength(capabilityToken(tag.name)) },
      placeholder: marker + JSON.stringify({ kind: tag.kind, name: tag.name, label: tag.label, id: tag.id, ...(tag.argumentEnd !== undefined ? { argumentLength: tag.argumentEnd - capabilityTokenEnd(tag) } : {}) }) };
  });
  const inputs = [...new Map(tags.map(tag => [tag.kind + ':' + tag.id, tag])).values()].map(tag =>
    tag.kind === 'skill' ? { type: 'skill', name: tag.name, path: tag.id } :
      { type: 'mention', name: tag.name, path: 'plugin://' + tag.id });
  return { tags, elements, inputs };
}

export function restoreCapabilities(input: RecordValue, text: string): CapabilityTag[] {
  if (!Array.isArray(input.text_elements) || !input.text_elements.length) return [];
  const bytes = Buffer.from(text);
  const raw = objects(input.text_elements).slice(0, 24).flatMap(element => {
    const placeholder = string(element.placeholder);
    if (!placeholder.startsWith(marker)) return [];
    const { start, end } = object(element.byteRange);
    if (typeof start !== 'number' || !Number.isSafeInteger(start) || start < 0 ||
      typeof end !== 'number' || !Number.isSafeInteger(end) || end <= start || end > bytes.length) return [];
    try {
      const tag = object(JSON.parse(placeholder.slice(marker.length)));
      if (typeof tag.label !== 'string' || !tag.label || tag.label.length > 300 || !validName(tag.name)) return [];
      const token = bytes.subarray(start, end).toString();
      if (token !== capabilityToken(tag.name) && token !== capabilityToken(tag.name, '$')) return [];
      const { argumentLength, ...capability } = tag;
      const argumentEnd = typeof argumentLength === 'number' && Number.isSafeInteger(argumentLength) && argumentLength > 0
        ? bytes.subarray(0, end).toString().length + argumentLength : undefined;
      return [{ ...capability, start: bytes.subarray(0, start).toString().length, ...(argumentEnd !== undefined ? { argumentEnd } : {}) }];
    } catch { return []; }
  });
  return capabilitySelections<CapabilityTag>(raw, text, true);
}
