import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { version } from './package.json';
import { canvasBuildVersion } from './scripts/build-version.ts';

export default defineConfig({
  // Canvas disables Vite HMR. Late optimizer discovery would replace the
  // chunks under an open tab, with no HMR reload to refresh its imports.
  optimizeDeps: {
    noDiscovery: true,
    include: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'react/jsx-dev-runtime',
      'streamdown', '@streamdown/code', '@streamdown/math', '@streamdown/mermaid', 'katex', 'jsxgraph'],
  },
  server: { watch: { ignored: ['**/.cache/**'] } },
  define: {
    __CANVAS_BUILD_VERSION__: JSON.stringify(canvasBuildVersion(fileURLToPath(new URL('.', import.meta.url)), version)),
  },
});
