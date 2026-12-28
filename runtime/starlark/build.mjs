import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
const cwd = dirname(fileURLToPath(import.meta.url));
function run(command,args) {
  const result=spawnSync(command,args,{cwd,stdio:'inherit'});
  if(result.error) throw result.error;
  if(result.status !== 0) process.exit(result.status ?? 1);
}
run('cargo',['build','--locked','--target','wasm32-unknown-unknown','--release']);
run('wasm-bindgen',['--target','web','--out-dir','pkg','target/wasm32-unknown-unknown/release/starlark_probe.wasm']);
