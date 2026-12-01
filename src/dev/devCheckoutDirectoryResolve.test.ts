import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { devCheckoutDirectoryResolve } from "./devCheckoutDirectoryResolve.js"

let root = ""
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

test("resolves worktrees, falls back outside git, and rejects other repositories", async () => {
  root = await mkdtemp(join(tmpdir(), "registry-checkout-"))
  const main = join(root, "main")
  const other = join(root, "other")
  const wt = join(root, "wt")
  await mkdir(main)
  await mkdir(other)
  execFileSync("git", ["init", "-q", main])
  execFileSync("git", [
    "-C",
    main,
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "initial",
  ])
  execFileSync("git", ["-C", main, "worktree", "add", "-q", "-b", "test", wt])
  execFileSync("git", ["init", "-q", other])
  const uid = process.getuid?.() ?? 0
  expect(await devCheckoutDirectoryResolve({ directory: wt, mainDirectory: main, uid })).toEqual({
    success: true,
    data: await realpath(wt),
  })
  expect(await devCheckoutDirectoryResolve({ directory: root, mainDirectory: main, uid })).toEqual({
    success: true,
    data: main,
  })
  const rejected = await devCheckoutDirectoryResolve({ directory: other, mainDirectory: main, uid })
  expect(rejected.success).toBe(false)
})
