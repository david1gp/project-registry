import { constants } from "node:fs"
import {
  appendFile,
  chmod,
  copyFile,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises"
import { basename, dirname, join } from "node:path"
import type { ManagedServiceFilesystem } from "./ManagedServiceFilesystem.js"

export function managedServiceFilesystemDefault(): ManagedServiceFilesystem {
  return {
    async list(directory) {
      return readdir(directory)
    },
    async read(path) {
      try {
        return await readFile(path, "utf8")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
        throw error
      }
    },
    async readPrefix(path, bytes) {
      let file: Awaited<ReturnType<typeof open>>
      try {
        file = await open(path, "r")
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
        throw error
      }
      try {
        const buffer = Buffer.alloc(bytes)
        const { bytesRead } = await file.read(buffer, 0, bytes, 0)
        return buffer.toString("utf8", 0, bytesRead)
      } finally {
        await file.close()
      }
    },
    async writeAtomic(path, content) {
      // Dot-prefixed temp name never matches unit files, so a crash
      // mid-write leaves no half unit systemd would load.
      const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`)
      await writeFile(temporary, content, { mode: 0o644 })
      await chmod(temporary, 0o644)
      await rename(temporary, path)
    },
    async normalizeUnitMode(path) {
      const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const info = await file.stat()
        if (!info.isFile()) throw new Error("managed unit is not a regular file")
        if ((info.mode & 0o7777) !== 0o644) await file.chmod(0o644)
      } finally {
        await file.close()
      }
    },
    async copyStamp(source, destination) {
      let timestamps: Awaited<ReturnType<typeof stat>>
      try {
        timestamps = await stat(source)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return
        throw error
      }
      await copyFile(source, destination)
      await utimes(destination, timestamps.atime, timestamps.mtime)
    },
    async remove(path) {
      await rm(path, { force: true })
    },
    async append(path, content) {
      await appendFile(path, content, { mode: 0o600 })
    },
  }
}
