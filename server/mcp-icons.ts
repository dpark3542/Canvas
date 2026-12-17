function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function iconSource(value: unknown, origin: unknown) {
  const icon = object(value);
  const src = icon?.src;
  if (typeof src !== 'string' || icon?.theme === 'dark') return;
  // Inline raster assets work for stdio servers, which have no HTTP origin.
  if (src.length <= 128 * 1024 && /^data:image\/(?:png|jpe?g|webp);base64,[a-z\d+/]+=*$/i.test(src)) return src;
  if (src.length > 2048 || typeof origin !== 'string' || !/^https:\/\//i.test(src)) return;
  try {
    const url = new URL(src);
    if (url.protocol === 'https:' && !url.username && !url.password && url.origin === origin) return url.href;
  } catch { /* An invalid asset is equivalent to no advertised icon. */ }
}

function uniqueMcpServer(inventory: unknown, server: string) {
  const rows = object(inventory)?.data;
  if (!Array.isArray(rows)) return undefined;
  const matches = rows.map(object).filter(row => row?.name === server);
  // Without an environment identity in the call, don't pick between two
  // registrations with the same name.
  if (matches.length !== 1 || object(inventory)?.nextCursor) return undefined;
  return matches[0];
}

export function selectMcpServerIcon(inventory: unknown, server: string): string | null {
  const entry = uniqueMcpServer(inventory, server);
  const icons = object(entry?.serverInfo)?.icons;
  if (!Array.isArray(icons)) return null;
  for (const icon of icons.slice(0, 16)) {
    const source = iconSource(icon, entry?.httpOrigin);
    if (source) return source;
  }
  return null;
}

export function mcpToolTitles(inventory: unknown, server: string): Record<string, string> {
  const tools = object(uniqueMcpServer(inventory, server)?.tools);
  return Object.fromEntries(Object.entries(tools ?? {}).flatMap(([name, value]) => {
    const tool = object(value);
    const title = [tool?.title, object(tool?.annotations)?.title]
      .find((value): value is string => typeof value === 'string' && !!value.trim() && value.trim().length <= 200);
    return title ? [[name, title.trim()]] : [];
  }));
}

export function validMcpServerName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 200 && !/[\u0000-\u001f]/.test(value);
}

export const maxMcpIconBytes = 24 * 1024;

export function customMcpIcon(value: unknown): string {
  const match = typeof value === 'string' && value.length <= Math.ceil(maxMcpIconBytes / 3) * 4 + 32
    ? /^data:image\/(png|jpeg|webp);base64,([a-z\d+/]+={0,2})$/i.exec(value) : null;
  if (match) {
    const bytes = Buffer.from(match[2], 'base64');
    if (bytes.length <= maxMcpIconBytes && bytes.toString('base64') === match[2]) {
      const kind = match[1].toLowerCase();
      if ((kind === 'png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
        || (kind === 'jpeg' && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
        || (kind === 'webp' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP')) return value as string;
    }
  }
  throw new Error('Choose a PNG, JPEG, or WebP icon (up to 24 KiB).');
}

export function validateMcpIconOverrides(value: unknown): Record<string, string> {
  const rows = Object.entries(object(value) ?? {});
  if (rows.length > 32) throw new Error('At most 32 custom MCP icons can be saved.');
  return Object.fromEntries(rows.map(([name, src]) => {
    if (!validMcpServerName(name)) throw new Error('Invalid MCP server name.');
    return [name, customMcpIcon(src)];
  }));
}

export function mcpServerRows(inventory: unknown) {
  const rows = object(inventory)?.data;
  return Array.isArray(rows) ? rows.flatMap(row => {
    const name = object(row)?.name;
    return validMcpServerName(name) ? [name] : [];
  }) : [];
}
