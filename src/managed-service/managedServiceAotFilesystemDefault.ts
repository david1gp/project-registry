import { readFile, stat } from "node:fs/promises"
import type { ManagedServiceAotFilesystem } from "./ManagedServiceAotFilesystem.js"

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT"
}

export function managedServiceAotFilesystemDefault(): ManagedServiceAotFilesystem {
  return {
    async readFile(path) {
      try {
        return await readFile(path, "utf8")
      } catch (error) {
        if (isMissing(error)) return undefined
        throw error
      }
    },
    async mtimeMs(path) {
      try {
        return (await stat(path)).mtimeMs
      } catch (error) {
        if (isMissing(error)) return undefined
        throw error
      }
    },
  }
}
