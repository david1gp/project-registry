/**
 * A `preview:start` script that runs a Bun AOT program: `[cd <dir> &&] [exec] bun [args…] --aot-program-file <path> [args…]`.
 * `directory` is relative to the project root; `aotProgramFile` is relative to that directory.
 */
export type ManagedServiceAotScript = {
  directory?: string
  aotProgramFile: string
  runtimeArgs: string[]
}
