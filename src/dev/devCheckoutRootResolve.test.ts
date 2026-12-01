import { afterEach, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { devCheckoutRootResolve } from "./devCheckoutRootResolve.js"

let root = ""
afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

test("explicit paths reject unrelated, malformed, forged and inaccessible checkouts while implicit paths fall back", async () => {
  root = await mkdtemp(join(tmpdir(), "registry-roots-"))
  const main = join(root, "site")
  const other = join(root, "other")
  const forged = join(root, "forged")
  await mkdir(main)
  await mkdir(other)
  await mkdir(forged)
  execFileSync("git", ["init", "-q", main])
  execFileSync("git", ["init", "-q", other])
  await writeFile(join(forged, ".git"), `gitdir: ${join(main, ".git")}\n`)
  const options = {
    roots: [{ path: root }],
    user: process.env.USER ?? "",
    project: "site",
    uid: process.getuid?.() ?? 0,
  }
  expect((await devCheckoutRootResolve({ ...options, directory: other, directoryExplicit: true })).success).toBe(false)
  expect((await devCheckoutRootResolve({ ...options, directory: forged, directoryExplicit: true })).success).toBe(false)
  expect(await devCheckoutRootResolve({ ...options, directory: other })).toMatchObject({
    success: true,
    data: { checkout: main },
  })
  await writeFile(join(forged, ".git"), "x".repeat(5000))
  expect((await devCheckoutRootResolve({ ...options, directory: forged, directoryExplicit: true })).success).toBe(false)
  if (options.uid !== 0) {
    await chmod(forged, 0o000)
    expect((await devCheckoutRootResolve({ ...options, directory: forged, directoryExplicit: true })).success).toBe(
      false,
    )
    await chmod(forged, 0o700)
  }
})
