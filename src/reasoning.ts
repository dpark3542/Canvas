/** Match the native reasoning-heading convention, not the summary body.
 * A new section is a native summary part. Plain heading lines are also
 * valid; blank lines separate their heading run from explanatory prose. */
export function reasoningSummaryRows(content: string, summaryParts?: string[]): string[] {
  const parts = summaryParts ?? (content.trim() ? [content] : []);
  return parts.flatMap(part => {
    const lines = part.trim().split(/\r?\n/);
    const titles: string[] = [];
    let comment = false;
    for (const raw of lines) {
      const line = raw.trim();
      if (comment || line.startsWith('<!--')) {
        comment = !line.includes('-->');
        continue;
      }
      if (!line) {
        if (titles.length) break;
        continue;
      }
      if (/^(?:\*|_|<|<!|<!-)$/.test(line)) continue;
      const leadingStrong = /^(?:\*\*(.+?)\*\*|__(.+?)__)/u.exec(line);
      if (leadingStrong) {
        const title = (leadingStrong[1] ?? leadingStrong[2]).trim();
        if (title) titles.push(title);
        // A formatted title denotes this section; its surplus prose is not a title.
        break;
      }
      // Wait for a split Markdown strong opener instead of rendering markup.
      if (/^(?:\*\*|__)/.test(line)) break;
      const heading = /^#{1,6}\s+(.+?)\s*#*$/u.exec(line);
      if (heading) {
        titles.push(heading[1].trim());
        break;
      }
      titles.push(line);
    }
    return titles.map(title => title.replace(/\x60([^\x60]+)\x60/g, '$1').trim()).filter(Boolean);
  });
}
