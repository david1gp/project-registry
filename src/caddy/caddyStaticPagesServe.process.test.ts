import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { caddyConfigGenerateFixtures } from "../../test/fixtures/caddyConfigGenerateFixtures.js"
import type { CaddyPagesRules } from "./CaddyPagesRules.js"
import { caddyConfigGenerate } from "./caddyConfigGenerate.js"
import { caddyPagesHeadersParse } from "./caddyPagesHeadersParse.js"
import { caddyPagesRedirectsParse } from "./caddyPagesRedirectsParse.js"

// Serves generated `kind: static` routes with a real Caddy and checks the Pages behaviour end to end:
// `.html` canonicalization (existence check, query kept, no loop) and uncacheable 404s.
const productionCaddyBinary = "/home/caddy/.local/bin/caddy"
const caddyBinary =
  Bun.which("caddy") ?? ((await Bun.file(productionCaddyBinary).exists()) ? productionCaddyBinary : null)

type Site = { name: string; spa: boolean; files: Record<string, string> }

const sites: Site[] = [
  {
    name: "pages",
    spa: false,
    files: {
      "index.html": "home",
      "datenschutz.html": "datenschutz",
      "foo/index.html": "foo index",
      "both.html": "both file",
      "both/index.html": "both index",
      "404.html": "not found page",
      "assets/app.js": "console.log(1)",
      "assets/page.html": "asset page",
      _redirects: "/app/* /index.html 200\n/legacy/* /datenschutz.html 200\n/old /datenschutz 301\n",
      _headers: "/*\n  Cache-Control: public, max-age=99\n  X-Pages: 1\n",
    },
  },
  {
    name: "plain",
    spa: false,
    files: { "index.html": "plain home", "docs/index.html": "docs", _headers: "/*\n  X-Pages: 1\n" },
  },
  {
    name: "spa",
    spa: true,
    files: { "index.html": "spa shell", "about.html": "about", "assets/app.js": "x" },
  },
]

let directory = ""
let child: ReturnType<typeof Bun.spawn> | undefined
const ports = new Map<string, number>()

function freePort(): number {
  const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("") })
  const port = server.port ?? 0
  server.stop(true)
  return port
}

async function request(site: string, path: string) {
  const response = await fetch(`http://127.0.0.1:${ports.get(site)}${path}`, { redirect: "manual" })
  return {
    status: response.status,
    location: response.headers.get("location"),
    cacheControl: response.headers.get("cache-control"),
    pages: response.headers.get("x-pages"),
    body: await response.text(),
  }
}

describe.skipIf(caddyBinary === null)("static Pages serving with a real Caddy", () => {
  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "project-registry-static-pages-"))
    const servers: Record<string, unknown> = {}
    for (const site of sites) {
      const root = join(directory, site.name)
      for (const [file, body] of Object.entries(site.files)) {
        await mkdir(join(root, file, ".."), { recursive: true })
        await writeFile(join(root, file), body)
      }
      const rules: CaddyPagesRules = {
        redirects: caddyPagesRedirectsParse(site.files._redirects ?? "").redirects,
        headers: caddyPagesHeadersParse(site.files._headers ?? "").headers,
      }
      const project = {
        ...caddyConfigGenerateFixtures.static,
        name: site.name,
        caddy: { ...caddyConfigGenerateFixtures.static.caddy, path: root, spa: site.spa },
      }
      const generated = caddyConfigGenerate([project], {}, new Map([[root, rules]]))
      if (!generated.success) throw new Error(generated.errorMessage)
      const route = (
        generated.data as unknown as { apps: { http: { servers: { srv0: { routes: Array<{ handle: unknown }> } } } } }
      ).apps.http.servers.srv0.routes[0]!
      const port = freePort()
      ports.set(site.name, port)
      servers[site.name] = {
        listen: [`127.0.0.1:${port}`],
        automatic_https: { disable: true },
        routes: [{ handle: route.handle }],
      }
    }
    const configPath = join(directory, "caddy.json")
    await writeFile(configPath, JSON.stringify({ admin: { disabled: true }, apps: { http: { servers } } }))
    child = Bun.spawn([caddyBinary!, "run", "--config", configPath], {
      stdout: "ignore",
      stderr: "ignore",
      env: { ...process.env, HOME: directory, XDG_DATA_HOME: directory, XDG_CONFIG_HOME: directory },
    })
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        await request("plain", "/")
        return
      } catch {
        await Bun.sleep(50)
      }
    }
    throw new Error("caddy did not start")
  })

  afterAll(async () => {
    child?.kill()
    await child?.exited
    if (directory !== "") await rm(directory, { force: true, recursive: true })
  })

  test("existing .html files redirect to their canonical URL with 308, keeping the query", async () => {
    for (const [path, location] of [
      ["/index.html", "/"],
      ["/index.html?x=1", "/?x=1"],
      ["/datenschutz.html?x=1&y=2", "/datenschutz?x=1&y=2"],
      ["/foo/index.html?x=1", "/foo/?x=1"],
      ["/foo/index.html", "/foo/"],
      ["/both.html", "/both"],
      ["/both/index.html", "/both/"],
      ["/assets/page.html?v=2", "/assets/page?v=2"],
    ] as const) {
      const response = await request("pages", path)
      expect({ path, status: response.status, location: response.location }).toEqual({ path, status: 308, location })
    }
    expect((await request("spa", "/about.html?q")).location).toBe("/about?q")
    expect((await request("spa", "/index.html")).location).toBe("/")
  })

  test("canonical targets are served without redirecting back", async () => {
    for (const [path, body] of [
      ["/", "home"],
      ["/?x=1", "home"],
      ["/datenschutz?x=1", "datenschutz"],
      ["/foo/?x=1", "foo index"],
      ["/both", "both file"],
      ["/both/", "both index"],
    ] as const) {
      const response = await request("pages", path)
      expect({ path, status: response.status, body: response.body }).toEqual({ path, status: 200, body })
    }
    expect((await request("spa", "/about")).body).toBe("about")
  })

  test("missing .html files are a 404, not a redirect", async () => {
    for (const path of ["/doesnotexist.html", "/missing/index.html", "/foo/nope.html", "/datenschutz/index.html"]) {
      const response = await request("pages", path)
      expect({ path, status: response.status, location: response.location, body: response.body }).toEqual({
        path,
        status: 404,
        location: null,
        body: "not found page",
      })
    }
    const plain = await request("plain", "/doesnotexist.html")
    expect([plain.status, plain.location]).toEqual([404, null])
  })

  test("200 rewrite targets are served, not canonicalized", async () => {
    const app = await request("pages", "/app/some/route")
    expect([app.status, app.location, app.body]).toEqual([200, null, "home"])
    const legacy = await request("pages", "/legacy/x?y=1")
    expect([legacy.status, legacy.location, legacy.body]).toEqual([200, null, "datenschutz"])
    const old = await request("pages", "/old?x=1")
    expect([old.status, old.location]).toEqual([301, "/datenschutz?x=1"])
  })

  test("every 404 is no-store and never carries _headers values", async () => {
    for (const [site, path, body] of [
      ["pages", "/does-not-exist", "not found page"],
      ["pages", "/assets/__nope.js", "not found page"],
      ["pages", "/doesnotexist.html", "not found page"],
      ["pages", "/_headers", "Not found"],
      ["pages", "/.env", "Not found"],
      ["plain", "/does-not-exist", ""],
      ["plain", "/assets/__nope.js", ""],
      ["plain", "/docs/nope.html", ""],
      ["spa", "/assets/__nope.js", ""],
      ["spa", "/missing.png", ""],
    ] as const) {
      const response = await request(site, path)
      expect({
        site,
        path,
        status: response.status,
        cacheControl: response.cacheControl,
        pages: response.pages,
      }).toEqual({ site, path, status: 404, cacheControl: "no-store", pages: null })
      expect(response.body).toBe(body)
    }
  })

  test("served files keep _headers and the default caching", async () => {
    const home = await request("pages", "/")
    expect([home.status, home.cacheControl, home.pages]).toEqual([200, "public, max-age=99", "1"])
    const plain = await request("plain", "/")
    expect([plain.status, plain.cacheControl, plain.pages]).toEqual([200, "no-cache", "1"])
    const asset = await request("spa", "/assets/app.js")
    expect([asset.status, asset.cacheControl]).toEqual([200, "public, max-age=31536000, immutable"])
    const fallback = await request("spa", "/deep/route")
    expect([fallback.status, fallback.body]).toEqual([200, "spa shell"])
  })
})
