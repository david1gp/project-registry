import { expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, stat, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { managedServiceFilesystemDefault } from "./managedServiceFilesystemDefault.js"

test("unit writes and normalization use mode 0644 even with a restrictive umask", async () => {
  const directory = await mkdtemp(join(tmpdir(), "registry-unit-mode-"))
  const path = join(directory, "example.service")
  const filesystem = managedServiceFilesystemDefault()
  const previous = process.umask(0o077)
  try {
    await filesystem.writeAtomic(path, "managed unit\n")
    expect((await stat(path)).mode & 0o7777).toBe(0o644)
    await chmod(path, 0o600)
    await filesystem.normalizeUnitMode(path)
    expect((await stat(path)).mode & 0o7777).toBe(0o644)
    expect(await readFile(path, "utf8")).toBe("managed unit\n")
    const link = join(directory, "link.service")
    await symlink(path, link)
    await expect(filesystem.normalizeUnitMode(link)).rejects.toThrow()
  } finally {
    process.umask(previous)
    await rm(directory, { recursive: true, force: true })
  }
})
