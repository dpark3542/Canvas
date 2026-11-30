import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const projectRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

// MSYS2's shared-library Node build makes Rolldown look for a GNU binding,
// which isn't published. Point it at the installed Windows x64 MSVC binding.
if (process.platform === "win32" && process.arch === "x64") {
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
  ["--watch", "server/index.ts", "--dev"],
  { cwd: projectRoot, stdio: "inherit", env: process.env },
);

child.on("error", (error) => {
  console.error("Failed to start the Canvas dev server:", error);
  process.exitCode = 1;
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exitCode = code ?? 1;
});
