/** One readable row per native reasoning summary section. A provider may
 * format the first line as a title, but it need not do so. Plain summaries
 * must remain visible, including while an initial title is still streaming. */
export function reasoningSummaryRows(content: string, summaryParts?: string[]): string[] {
  const parts = summaryParts ?? (content.trim() ? [content] : []);
  return parts.flatMap(part => {
    const trimmed = part.trim();
    if (!trimmed) return [];
    const first = trimmed.split(/\r?\n/, 1)[0];
    const heading = /^(?:#{1,6}\s+(.+?)\s*#*|\*\*(\S[^*]*?)\*\*:?|__(\S[^_]*?)__:?)$/u.exec(first);
    const title = heading?.[1] ?? heading?.[2] ?? heading?.[3];
    // Render the actual plain summary when no title exists. An unfinished
    // opening strong marker is presentation, not an excuse to hide the row.
    const label = title?.trim() ?? trimmed.replace(/^\*\*|^__/, '').replace(/\*\*|__/g, '');
    return label.trim() ? [label.replace(/\x60([^\x60]+)\x60/g, '$1').trim()] : [];
  });
}
