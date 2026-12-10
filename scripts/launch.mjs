import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { readShutdownHook } from "./shutdown-hook.mjs";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

export async function launchCanvas({ dev }) {
  const shutdownHook = await readShutdownHook().catch(error => {
    console.warn(`Canvas auto-shutdown is off: ${error.message}`);
  });
  let portText = process.env.PORT ?? "5173";
  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === "--port") portText = process.argv[++i];
    else if (arg.startsWith("--port=")) portText = arg.slice(7);
  }
  if (!/^\d+$/.test(portText ?? "") || Number(portText) > 65535) throw new Error("Canvas port must be between 0 and 65535.");
  const { startUpdateSupervisor } = await import("./update-supervisor.mjs");
  const supervisor = dev || shutdownHook ? await startUpdateSupervisor(projectRoot, {
    port: Number(portText), skipUnsupported: true, dev, shutdownHook, onShutdown: () => void stop(),
  }) : undefined;

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    try { await supervisor.close(); process.exit(0); }
    catch (error) { console.error(error); process.exit(1); }
  }

  if (supervisor) {
    console.log(`\nCanvas · Codex\n${supervisor.url}/#${supervisor.token}\n\nOpen this private URL. Ctrl+C stops Canvas.\n`);
    for (const signal of ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? ["SIGBREAK"] : [])]) process.on(signal, stop);
  } else {
    // MSYS2's shared-library Node build makes Rolldown look for a GNU binding,
    // which isn't published. Point it at the installed Windows x64 MSVC binding.
    if (dev && process.platform === "win32" && process.arch === "x64") {
      const bindingPath = resolve(
        projectRoot,
        "node_modules/@rolldown/binding-win32-x64-msvc/rolldown-binding.win32-x64-msvc.node",
      );
      if (existsSync(bindingPath)) {
        process.env.NAPI_RS_NATIVE_LIBRARY_PATH ??= bindingPath;
      }
    }

    const child = spawn(
      process.execPath,
      [...(dev ? ["--watch"] : []), "server/index.ts", ...(dev ? ["--dev"] : []), "--port", portText],
      { cwd: projectRoot, stdio: "inherit", env: process.env },
    );

    child.on("error", (error) => {
      console.error("Failed to start the Canvas dev server:", error);
      process.exitCode = 1;
    });

    for (const signal of ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? ["SIGBREAK"] : [])]) {
      process.on(signal, () => child.kill(signal));
    }

    child.on("exit", (code, signal) => {
      process.exitCode = code ?? (signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1);
    });
  }
}
