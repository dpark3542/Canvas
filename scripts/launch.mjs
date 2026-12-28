import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

export async function launchCanvas({ dev, autoUpdate }) {
  let portText = process.env.PORT ?? "5173";
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === "--port") portText = process.argv[++i];
    else if (arg.startsWith("--port=")) portText = arg.slice(7);
  }
  if (!/^\d+$/.test(portText ?? "") || Number(portText) > 65535) throw new Error("Canvas port must be between 0 and 65535.");
  if (!dev) {
    const { prepareProduction } = await import("./production.mjs");
    await prepareProduction(projectRoot);
  }
  const { startUpdateSupervisor } = await import("./update-supervisor.mjs");
  const supervisor = await startUpdateSupervisor(projectRoot, {
    port: Number(portText), skipUnsupported: true, dev, autoUpdate,
  });

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    try { await supervisor.close(); process.exit(0); }
    catch (error) { console.error(error); process.exit(1); }
  }

  console.log(`\nCanvas · Codex\n${supervisor.url}/#${supervisor.token}\n\nOpen this private URL. Ctrl+C stops Canvas.\n`);
  for (const signal of ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? ["SIGBREAK"] : [])]) process.on(signal, stop);
}
