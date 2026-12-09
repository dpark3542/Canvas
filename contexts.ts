import type { ContextItem } from './shared.ts';

export const assumptionStatement = /^(?:please\s+)?(?:assume\b|assuming\b|(?:we|you)\s+(?:can|should)\s+assume\b|(?:my|our|the|an?)\s+assumption\b|(?:take|treat) .+ as (?:a given|given)\b)/i;

// These concern what the agent is allowed to do, not technology choices,
// response style, task requests or goals (even if worded as commands).
const permissionActions = [
  /\b(?:edit|modify|change|write|create|delete|read|access|touch|overwrite)\b[^.!?\n]*\b(?:files?|director(?:y|ies)|folders?|repo(?:sitory)?|workspace|disk|credentials|secrets)\b/i,
  /\b(?:execute|run|invoke)\b[^.!?\n]*\b(?:commands?|scripts?|tools?|shell|terminal|tests?|code)\b/i,
  /\b(?:use|access|browse|search)\b[^.!?\n]*\b(?:the web|the internet|the network|shell|terminal|tools?|mcp)\b/i,
  /\b(?:install|uninstall|download|upload|push|commit|publish|deploy)\b/i,
  /\b(?:send|contact)\b[^.!?\n]*\b(?:emails?|messages?|slack|teams|third parties|external services)\b/i,
];
const restriction = /^(?:please\s+)?(?:(?:you\s+)?(?:do not|don['’]t|never|must not|may not|cannot|can['’]t)\s+|(?:you\s+may\s+)?only\s+)/i;
const restrictedMode = /^(?:no\s+(?:file (?:edits?|writes?)|commands?|shell(?: access)?|network(?: access)?|internet(?: access)?|tool(?: use)?|writes?)\b|(?:read[- ]?only|readonly)\s*(?:mode\b|(?:commands?\s+)?only\b|[.!]?$))/i;
const approvalGate = /\b(?:without (?:my |explicit )?(?:approval|permission|confirmation)|only (?:if|after|with) (?:i |my |explicit )?(?:approve|approval|permission|confirmation|confirm))\b/i;
export function hardPermission(text: string): boolean {
  const value = text.trim().replace(/^(?:for (?:this|the) (?:chat|conversation|session)|in this (?:chat|conversation|session)),\s*/i, '');
  if (/\b(?:for this turn|just this once|this time only)\b/i.test(value)) return false;
  return restrictedMode.test(value) || (permissionActions.some(action => action.test(value)) && (restriction.test(value) || approvalGate.test(value))) ||
    /^(?:please\s+)?(?:stay|work|operate|keep (?:this|it))\s+(?:strictly\s+)?(?:in\s+)?read[- ]?only\b/i.test(value);
}

export function eligibleContext(item: ContextItem): boolean {
  return item.kind === 'assumption' || (item.kind === 'guardrail' && hardPermission(item.text));
}

export function contextSource(message: string) {
  return (message.split(/\n\s*Conversation annotations \(quoted text is reference material; comments are my requests\):/i, 1)[0] ?? '')
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[ \t]*$|$(?![\s\S]))/gm, '\n')
    .replace(/^\s*>[^\n]*$/gm, '');
}

// Match complete clauses, rather than a phrase embedded in a question,
// hypothetical, or a longer rule with a qualifying condition.
export function directEvidence(source: string, quote: string): boolean {
  if (/\n|[.!?]\s+[A-Z]/.test(quote)) return false;
  for (let offset = source.indexOf(quote); offset !== -1; offset = source.indexOf(quote, offset + 1)) {
    const before = source.slice(0, offset).split(/\n|[.!?](?=\s)/).at(-1)?.trim() ?? '';
    const after = source.slice(offset + quote.length);
    if (/^(?:[-*]|\d+\.)?$/.test(before) &&
      (!after || /^(?:[ \t]*[.!](?:\s|$)|[ \t]*\n|[ \t]*$)/.test(after) || /[.!?]$/.test(quote))) return true;
  }
  return false;
}
