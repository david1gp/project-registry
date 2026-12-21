import { basename } from "node:path"

/**
 * The per-binary env key suffix: the `.aot` basename without its extension,
 * uppercased, with every non-alphanumeric character as `_`
 * (`aot/web.aot` → `WEB`, `.bun-aot/my-worker.aot` → `MY_WORKER`).
 */
export function managedServiceAotName(aotProgramFile: string): string {
  return basename(aotProgramFile)
    .replace(/\.aot$/, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "_")
}
