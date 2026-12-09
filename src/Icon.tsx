import type { CSSProperties } from 'react';

const paths = {
  panel: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm4 0v18',
  panelRight: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm12 0v18',
  edit: 'm14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14v6Zm7-16H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v2M3 7v12a1 1 0 0 0 1 1h15l3-10H6L3 20',
  folderClosed: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  grip: 'M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01',
  chevron: 'm9 5 7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  arrow: 'M12 20V4m-7 7 7-7 7 7',
  stop: 'M7 7h10v10H7z',
  close: 'm6 6 12 12M18 6 6 18',
  file: 'M14 3H5v18h14V8l-5-5Zm0 0v5h5M8 12h8M8 16h6',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6',
  terminal: 'M3 4h18v16H3V4Zm4 4 4 4-4 4m6 0h4',
  tool: 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 10v8M3 8l9 5 9-5',
  sparkles: 'M10 3l1.8 5.2L17 10l-5.2 1.8L10 17l-1.8-5.2L3 10l5.2-1.8L10 3Zm9 9 1 3 3 1-3 1-1 3-1-3-3-1 3-1 1-3Z',
  brain: 'M9 4a3 3 0 0 0-3 5 3.5 3.5 0 0 0-1 6.5A3.5 3.5 0 0 0 10 20m5-16a3 3 0 0 1 3 5 3.5 3.5 0 0 1 1 6.5A3.5 3.5 0 0 1 14 20M12 4v16M8 9h4M12 9h4M8 14h4M12 14h4',
  copy: 'M9 8h11v13H9V8ZM5 16H3V3h12v2',
  check: 'm5 12 4 4L19 6',
  dot: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  spinner: 'M12 3a9 9 0 1 1-9 9',
  image: 'M3 4h18v16H3V4Zm0 12 6-6 7 10m-3-5 4-4 4 4M16 7h.01',
  comment: 'M4 3h16v14H9l-5 4V3Zm4 5h8m-8 4h6',
  bookmark: 'M7 3h10v18l-5-3-5 3V3Z',
  context: 'M4 5h16M4 12h16M4 19h10',
  settings: 'M9.5 3h5l.7 2.6 2 .9 2.4-.9 2.5 4.3-2 1.7v2.2l2 1.7-2.5 4.3-2.4-.9-2 .9-.7 2.2h-5l-.7-2.2-2-.9-2.4.9-2.5-4.3 2-1.7v-2.2l-2-1.7 2.5-4.3 2.4.9 2-.9.7-2.6ZM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  code: 'm8 8-4 4 4 4m8-8 4 4-4 4m-2-10-4 16',
  table: 'M3 4h18v16H3V4Zm0 5h18M3 14h18M10 9v11',
  diagram: 'M5 5h6v5H5V5Zm8 9h6v5h-6v-5ZM8 10v3m0 0h5m0 0v1',
} as const;
export function Icon({ name, size = 18, style }: { name: keyof typeof paths; size?: number; style?: CSSProperties }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill={name === 'stop' || name === 'dot' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={name === 'more' || name === 'grip' ? 3 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}><path d={paths[name]} /></svg>;
}
