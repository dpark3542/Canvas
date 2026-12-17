import test from 'node:test';
import assert from 'node:assert/strict';
import { customMcpIcon, mcpServerRows, mcpToolTitles, selectMcpServerIcon, validateMcpIconOverrides } from '../server/mcp-icons.ts';

const host = 'https://mcp.example.invalid';
const name = 'docs';
const inline = 'data:image/png;base64,aWNvbg==';
const server = (icons: unknown[]) => ({ name, httpOrigin: host, serverInfo: { icons }, tools: { read: { icons: [{ src: inline }] } } });
const inventory = (icons: unknown[]) => ({ data: [server(icons)] });

test('MCP branding uses only server-level light or neutral icons', () => {
  assert.equal(selectMcpServerIcon(inventory([{ src: host + '/dark.svg', theme: 'dark' }, { src: host + '/light.svg', theme: 'light' }]), name), host + '/light.svg');
  assert.equal(selectMcpServerIcon(inventory([{ src: inline }]), name), inline);
  assert.equal(selectMcpServerIcon(inventory([]), name), null, 'per-tool icons are not used');
});

test('MCP icon falls back for missing, ambiguous, or unsuitable metadata', () => {
  assert.equal(selectMcpServerIcon(undefined, name), null);
  assert.equal(selectMcpServerIcon(inventory([{ src: inline }]), 'other'), null);
  assert.equal(selectMcpServerIcon({ data: [server([{src: inline}]), server([{src: inline}])] }, name), null);
  assert.equal(selectMcpServerIcon(inventory([
    { src: 'https://other.example.invalid/foreign.svg' },
    { src: 'http://mcp.example.invalid/unsecured.png' },
    { src: 'https://user:pass@mcp.example.invalid/credentials.png' },
    { src: 'data:image/svg+xml;base64,PHN2Zy8+' },
    { src: 'https://%fail' },
  ]), name), null);
});

test('custom icons accept bounded raster data and keep exact MCP aliases', () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  assert.equal(customMcpIcon(png), png);
  assert.equal(Object.getOwnPropertyDescriptor(validateMcpIconOverrides({ ['__proto__']: png }), '__proto__')?.value, png);
  for (const src of ['https://example.org/icon.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,PHN2Zz4=']) {
    assert.throws(() => customMcpIcon(src), /Choose a PNG/);
  }
  assert.deepEqual(mcpServerRows({ data: [{ name: 'one', tools: { x: {} } }, { name: 'other' }, null, { name: '' }] }), ['one', 'other']);
});

test('selects advertised tool titles from the matching MCP server only', () => {
  const entry = { name, tools: {
    find_docs: { title: ' Search Documentation ', annotations: { title: 'Lower precedence' } },
    fetch_doc: { title: ' ', annotations: { title: 'Read Documentation' } },
    no_title: { description: 'Not the title' },
  } };
  assert.deepEqual(mcpToolTitles({ data: [entry] }, name), {
    find_docs: 'Search Documentation', fetch_doc: 'Read Documentation',
  });
  assert.deepEqual(mcpToolTitles({ data: [entry, entry] }, name), {});
  assert.deepEqual(mcpToolTitles({ data: [entry], nextCursor: 'more' }, name), {});
  assert.deepEqual(mcpToolTitles({ data: [entry] }, 'other'), {});
});
