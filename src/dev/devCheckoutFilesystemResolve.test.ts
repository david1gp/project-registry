import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { devCheckoutFilesystemResolve } from "./devCheckoutFilesystemResolve.js"

describe("devCheckoutFilesystemResolve access checks", () => {
  test("checks both checkout and git paths using the injected requesting-user checker", async () => {
    const dir = await mkdtemp(join(tmpdir(), "checkout-access-"))
    try {
      await mkdir(join(dir, ".git"))
      const checked: string[] = []
      const result = await devCheckoutFilesystemResolve(dir, 0, "root", async (path, user, directory) => {
        expect(user).toBe("root")
        expect(directory).toBe(true)
        checked.push(path)
        return true
      })
      expect(result?.top).toBe(dir)
      expect(checked).toContain(join(dir, ".git"))
      await expect(
        devCheckoutFilesystemResolve(dir, 0, "root", async (path) => path !== join(dir, ".git")),
      ).rejects.toThrow("checkout inaccessible")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
