import type { CSSProperties } from 'react';
// The original language marks from devicons/devicon; bundled with Canvas.
import rustLogo from './icons/rust.svg';
import cppLogo from './icons/cpp.svg';
import javaLogo from './icons/java.svg';
import sqliteLogo from './icons/sqlite.svg';

const paths = {
  git: 'm12 2 10 10-10 10L2 12 12 2ZM8 6l2.5 2.5m2 2 3.5 3.5m-4.5-3v4.5m0-7a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Zm0 7a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Zm5-2a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5Z',
  panel: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm4 0v18',
  panelRight: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Zm12 0v18',
  edit: 'm14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14v6Zm7-16H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6',
  pencil: 'm14 5 5 5M4 20l5-1L21 7a2 2 0 0 0-5-5L4 14v6Z',
  pause: 'M9 6v12m6-12v12',
  pauseCircle: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM10 9v6m4-6v6',
  playCircle: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM10 8.5l5 3.5-5 3.5Z',
  archive: 'M3 4h18v5H3zM5 9v11h14V9M10 13h4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v2M3 7v12a1 1 0 0 0 1 1h15l3-10H6L3 20',
  folderClosed: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  chevron: 'm9 5 7 7-7 7',
  plus: 'M12 5v14M5 12h14',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  arrow: 'M12 20V4m-7 7 7-7 7 7',
  disconnected: 'M3 9a14 14 0 0 1 4-2m4-1c3.6-.3 7.1.7 10 3M6 12a9 9 0 0 1 4-1.8m5 .4a9 9 0 0 1 3 1.4m-9 3a5 5 0 0 1 4.7-1.1M12 18h.01M3 3l18 18',
  externalLink: 'M13 4h7v7m0-7-9 9m7 0v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h5',
  stop: 'M7 7h10v10H7z',
  close: 'm6 6 12 12M18 6 6 18',
  file: 'M14 3H5v18h14V8l-5-5Zm0 0v5h5M8 12h8M8 16h6',
  zoomIn: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 4v6m-3-3h6m2 5 5 5',
  zoomOut: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm-3 7h6m2 5 5 5',
  resetView: 'M3 12a9 9 0 1 1 2.6 6.4M3 5v7h7',
  search: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm5 12 6 6',
  terminal: 'M3 4h18v16H3V4Zm4 4 4 4-4 4m6 0h4',
  tool: 'm12 3 9 5v8l-9 5-9-5V8l9-5Zm0 10v8M3 8l9 5 9-5',
  // Official MCP mark: modelcontextprotocol/docs/favicon.svg (180 × 180).
  mcp: 'M18 84.8528L85.8822 16.9706C95.2548 7.59798 110.451 7.59798 119.823 16.9706V16.9706C129.196 26.3431 129.196 41.5391 119.823 50.9117L68.5581 102.177 M69.2652 101.47L119.823 50.9117C129.196 41.5391 144.392 41.5391 153.765 50.9117L154.118 51.2652C163.491 60.6378 163.491 75.8338 154.118 85.2063L92.7248 146.6C89.6006 149.724 89.6006 154.789 92.7248 157.913L105.331 170.52 M102.853 33.9411L52.6482 84.1457C43.2756 93.5183 43.2756 108.714 52.6482 118.087V118.087C62.0208 127.459 77.2167 127.459 86.5893 118.087L136.794 67.8822',
  sparkles: 'M10 3l1.8 5.2L17 10l-5.2 1.8L10 17l-1.8-5.2L3 10l5.2-1.8L10 3Zm9 9 1 3 3 1-3 1-1 3-1-3-3-1 3-1 1-3Z',
  brain: 'M9 4a3 3 0 0 0-3 5 3.5 3.5 0 0 0-1 6.5A3.5 3.5 0 0 0 10 20m5-16a3 3 0 0 1 3 5 3.5 3.5 0 0 1 1 6.5A3.5 3.5 0 0 1 14 20M12 4v16M8 9h4M12 9h4M8 14h4M12 14h4',
  copy: 'M9 8h11v13H9V8ZM5 16H3V3h12v2',
  check: 'm5 12 4 4L19 6',
  dot: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z',
  progressOpen: 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Z',
  clock: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 4v5l3 2',
  spinner: 'M12 3a9 9 0 1 1-9 9',
  image: 'M3 4h18v16H3V4Zm0 12 6-6 7 10m-3-5 4-4 4 4M16 7h.01',
  comment: 'M4 3h16v14H9l-5 4V3Zm4 5h8m-8 4h6',
  bookmark: 'M7 3h10v18l-5-3-5 3V3Z',
  context: 'M4 5h16M4 12h16M4 19h10',
  hook: 'M13.25 5a2.5 2.5 0 1 1 5 0 2.5 2.5 0 0 1-5 0ZM15.75 7.5v9a5 5 0 0 1-10 0v-4l3.5 3.5',
  settings: 'M9.5 3h5l.7 2.6 2 .9 2.4-.9 2.5 4.3-2 1.7v2.2l2 1.7-2.5 4.3-2.4-.9-2 .9-.7 2.2h-5l-.7-2.2-2-.9-2.4.9-2.5-4.3 2-1.7v-2.2l-2-1.7 2.5-4.3 2.4.9 2-.9.7-2.6ZM15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0Z',
  code: 'm8 8-4 4 4 4m8-8 4 4-4 4m-2-10-4 16',
  table: 'M3 4h18v16H3V4Zm0 5h18M3 14h18M10 9v11',
  diagram: 'M5 5h6v5H5V5Zm8 9h6v5h-6v-5ZM8 10v3m0 0h5m0 0v1',
} as const;
export function Icon({ name, size = 18, style }: { name: keyof typeof paths | 'python' | 'node' | 'npm' | 'rust' | 'cpp' | 'java' | 'sqlite'; size?: number; style?: CSSProperties }) {

  if (name === 'rust' || name === 'cpp' || name === 'java' || name === 'sqlite') return <img width={size} height={size} src={name === 'rust' ? rustLogo : name === 'cpp' ? cppLogo : name === 'java' ? javaLogo : sqliteLogo} alt="" aria-hidden="true" style={style} />;

  // Node.js JS icon from https://nodejs.org/static/logos/jsIconGreen.svg.
  if (name === 'node') return <svg width={size} height={size} viewBox="0 0 71 80" fill="#5FA04E" aria-hidden="true" style={style}><path d="M35.625 79.5c-1.081 0-2.09-.288-3.028-.792l-9.59-5.686c-1.442-.792-.721-1.08-.289-1.224 1.947-.648 2.308-.792 4.327-1.944.216-.144.504-.072.72.072l7.356 4.391c.288.144.649.144.865 0l28.77-16.628c.289-.144.433-.431.433-.791V23.714c0-.36-.144-.648-.432-.792L35.986 6.366c-.288-.144-.65-.144-.865 0L6.35 22.922c-.29.144-.434.504-.434.792v33.184c0 .287.145.647.433.791l7.86 4.535c4.254 2.16 6.922-.36 6.922-2.879V26.593c0-.432.36-.864.865-.864h3.678c.432 0 .865.36.865.864v32.752c0 5.687-3.1 8.998-8.509 8.998-1.658 0-2.956 0-6.633-1.8l-7.572-4.319A6.073 6.073 0 0 1 .798 56.97V23.786a6.073 6.073 0 0 1 3.028-5.255l28.77-16.628c1.804-1.008 4.255-1.008 6.058 0l28.77 16.628a6.073 6.073 0 0 1 3.029 5.255V56.97a6.073 6.073 0 0 1-3.029 5.254l-28.77 16.628c-.865.36-1.947.648-3.029.648Z" /><path d="M44.567 56.682c-12.62 0-15.215-5.759-15.215-10.654 0-.432.36-.864.865-.864h3.75c.433 0 .793.288.793.72.577 3.815 2.235 5.687 9.879 5.687 6.057 0 8.652-1.368 8.652-4.607 0-1.871-.72-3.24-10.167-4.175-7.86-.792-12.762-2.52-12.762-8.782 0-5.83 4.903-9.285 13.123-9.285 9.23 0 13.772 3.167 14.35 10.077 0 .216-.073.432-.217.648-.144.144-.36.288-.577.288h-3.822a.844.844 0 0 1-.793-.648c-.865-3.96-3.1-5.255-9.013-5.255-6.634 0-7.427 2.304-7.427 4.031 0 2.088.937 2.736 9.879 3.887 8.869 1.152 13.05 2.808 13.05 8.998 0 6.335-5.263 9.934-14.348 9.934Z" /></svg>;
  if (name === 'npm') return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" style={style}><rect x="1" y="5" width="22" height="14" rx="2" fill="#CB3837" /><text x="12" y="15.2" textAnchor="middle" fill="white" fontFamily="monospace" fontWeight="700" fontSize="10.5">npm</text></svg>;
  // Python mark from devicons/devicon/icons/python/python-original.svg,
  // using solid brand colors and tight bounds for the common icon size.
  if (name === 'python') return <svg width={size} height={size} viewBox="12 12 104 104" aria-hidden="true" style={style}><path fill="#3776AB" d="M63.391 1.988c-4.222.02-8.252.379-11.8 1.007-10.45 1.846-12.346 5.71-12.346 12.837v9.411h24.693v3.137H29.977c-7.176 0-13.46 4.313-15.426 12.521-2.268 9.405-2.368 15.275 0 25.096 1.755 7.311 5.947 12.519 13.124 12.519h8.491V67.234c0-8.151 7.051-15.34 15.426-15.34h24.665c6.866 0 12.346-5.654 12.346-12.548V15.833c0-6.693-5.646-11.72-12.346-12.837-4.244-.706-8.645-1.027-12.866-1.008zM50.037 9.557c2.55 0 4.634 2.117 4.634 4.721 0 2.593-2.083 4.69-4.634 4.69-2.56 0-4.633-2.097-4.633-4.69-.001-2.604 2.073-4.721 4.633-4.721z" transform="translate(0 10.26)" /><path fill="#FFD343" d="M91.682 28.38v10.966c0 8.5-7.208 15.655-15.426 15.655H51.591c-6.756 0-12.346 5.783-12.346 12.549v23.515c0 6.691 5.818 10.628 12.346 12.547 7.816 2.297 15.312 2.713 24.665 0 6.216-1.801 12.346-5.423 12.346-12.547v-9.412H63.938v-3.138h37.012c7.176 0 9.852-5.005 12.348-12.519 2.578-7.735 2.467-15.174 0-25.096-1.774-7.145-5.161-12.521-12.348-12.521h-9.268zM77.809 87.927c2.561 0 4.634 2.097 4.634 4.692 0 2.602-2.074 4.719-4.634 4.719-2.55 0-4.633-2.117-4.633-4.719 0-2.595 2.083-4.692 4.633-4.692z" transform="translate(0 10.26)" /></svg>;
  return <svg width={size} height={size} viewBox={name === "mcp" ? "0 0 180 180" : "0 0 24 24"} fill={name === 'stop' || name === 'dot' ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={name === 'mcp' ? 12 : name === 'more' ? 3 : 1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}><path d={paths[name]} /></svg>;
}
