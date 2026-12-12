import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { version } from './package.json';
import { canvasBuildVersion } from './scripts/build-version.ts';

export default defineConfig({
  server: { watch: { ignored: ['**/.cache/**'] } },
  define: {
    __CANVAS_BUILD_VERSION__: JSON.stringify(canvasBuildVersion(fileURLToPath(new URL('.', import.meta.url)), version)),
  },
});
