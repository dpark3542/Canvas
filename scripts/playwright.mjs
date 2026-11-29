import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toLowerCase() === 'playwright_browsers_path') delete env[key];
env.PLAYWRIGHT_BROWSERS_PATH = resolve(root, '.cache', 'ms-playwright');

const child = spawn(process.execPath, [resolve(root, 'node_modules', '@playwright', 'test', 'cli.js'), ...process.argv.slice(2)], {
  cwd: root, env, stdio: 'inherit', windowsHide: true,
});
child.once('error', error => { console.error(error); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });
