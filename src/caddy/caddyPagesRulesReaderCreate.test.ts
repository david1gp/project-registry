import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { caddyPagesRulesReaderCreate } from "./caddyPagesRulesReaderCreate.js"

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pages-rules-"))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe("caddyPagesRulesReaderCreate", () => {
  test("reads both files per root and skips roots without them", async () => {
    const site = join(dir, "site")
    const empty = join(dir, "empty")
    await mkdir(site)
    await mkdir(empty)
    await writeFile(join(site, "_redirects"), "/old /new 301\n/bad\n")
    await writeFile(join(site, "_headers"), "/assets/*\n  X-A: 1\n")
    const logs: string[] = []
    const read = caddyPagesRulesReaderCreate({ log: (message) => logs.push(message) })

    const rules = await read([site, empty, join(dir, "missing"), "relative"])

    expect([...rules.keys()]).toEqual([site])
    expect(rules.get(site)).toEqual({
      redirects: [{ from: "/old", to: "/new", status: 301 }],
      headers: [{ pattern: "/assets/*", set: [["X-A", "1"]], detach: [] }],
    })
    expect(logs).toEqual([
      `pages rules: ${site}/_redirects:2 skipped: expected \`from to [status]\``,
      `pages rules: ${site}/_redirects loaded 1 redirects, 1 skipped`,
      `pages rules: ${site}/_headers loaded 1 header rules, 0 skipped`,
    ])
  })

  test("logs once per file change and picks up a swapped file", async () => {
    await writeFile(join(dir, "_redirects"), "/a /b 301\n")
    const logs: string[] = []
    const read = caddyPagesRulesReaderCreate({ log: (message) => logs.push(message) })

    expect((await read([dir])).get(dir)?.redirects).toHaveLength(1)
    expect((await read([dir])).get(dir)?.redirects).toHaveLength(1)
    expect(logs).toHaveLength(1)

    // A deploy swaps the root: new inode, new content.
    await rm(join(dir, "_redirects"))
    await writeFile(join(dir, "_redirects"), "/a /b 301\n/c /d 302\n")
    await utimes(join(dir, "_redirects"), new Date(), new Date(Date.now() + 5_000))
    expect((await read([dir])).get(dir)?.redirects).toHaveLength(2)
    expect(logs).toHaveLength(2)

    await rm(join(dir, "_redirects"))
    expect((await read([dir])).has(dir)).toBe(false)
  })

  test("does not follow symlinks or read non-regular files", async () => {
    const secret = join(dir, "secret")
    await writeFile(secret, "/x /leak 301\n")
    const site = join(dir, "site")
    await mkdir(site)
    await symlink(secret, join(site, "_redirects"))
    await mkdir(join(site, "_headers"))
    const logs: string[] = []
    const read = caddyPagesRulesReaderCreate({ log: (message) => logs.push(message) })

    expect((await read([site])).has(site)).toBe(false)
    expect((await read([site])).has(site)).toBe(false)
    expect(logs).toEqual([
      `pages rules: ${site}/_redirects ignored: symlinks are not followed`,
      `pages rules: ${site}/_headers ignored: not a regular file`,
    ])
  })
})
