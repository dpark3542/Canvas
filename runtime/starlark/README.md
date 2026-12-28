# Starlark WASM runtime

The committed `pkg/` artifacts are built from the pinned Cargo lockfile,
Rust toolchain, and wasm-bindgen CLI version 0.2.131. Normal Canvas builds
consume those artifacts without a Rust toolchain. To rebuild them, make
the pinned Rust toolchain and matching local wasm-bindgen executable
available and run `node runtime/starlark/build.mjs`.

The runtime has a hard 32 MiB WebAssembly linear memory ceiling, plus
best-effort interpreter heap, tick and call stack budgets. Only the
standard Starlark globals are registered, with no module loader or host
capability functions. Inputs and compiled globals are frozen. A browser
worker watchdog must still terminate over-budget or trapped execution and
reinitialize the runtime. These interpreter limits are not a substitute
for isolation from the host.
