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

export function selectMcpServerIcon(inventory: unknown, server: string): string | null {
  const rows = object(inventory)?.data;
  if (!Array.isArray(rows)) return null;
  const matches = rows.map(object).filter(row => row?.name === server);
  // Without an environment identity in the call, don't pick between two
  // registrations with the same name.
  if (matches.length !== 1 || object(inventory)?.nextCursor) return null;
  const entry = matches[0];
  const icons = object(entry?.serverInfo)?.icons;
  if (!Array.isArray(icons)) return null;
  for (const icon of icons.slice(0, 16)) {
    const source = iconSource(icon, entry?.httpOrigin);
    if (source) return source;
  }
  return null;
}
