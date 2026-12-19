import { describe, expect, test } from "bun:test"
import { caddyConfigGenerateFixtures } from "../../test/fixtures/caddyConfigGenerateFixtures.js"
import { caddyConfigOidcFixtures } from "../../test/fixtures/caddyConfigOidcFixtures.js"
import { caddyStaticRouteFixtures as staticRoutes } from "../../test/fixtures/caddyStaticRouteFixtures.js"
import { projectNormalize } from "../project/projectNormalize.js"
import { projectPortNext } from "../project/projectPortNext.js"
import { caddyConfigGenerate } from "./caddyConfigGenerate.js"
import { caddyPagesRoutes } from "./caddyPagesRoutes.js"

function routesOf(config: {
  apps: { http: { servers: { srv0: { routes: unknown[] } } } }
}): Array<Record<string, unknown>> {
  return config.apps.http.servers.srv0.routes as Array<Record<string, unknown>>
}

function hostOf(route: Record<string, unknown>): string[] {
  const match = route.match as Array<{ host: string[] }>
  return match[0]!.host
}

function innerRoutesOf(route: Record<string, unknown>): Array<Record<string, unknown>> {
  const handle = route.handle as Array<{ routes: Array<Record<string, unknown>> }>
  return handle[0]!.routes
}

// Must stay in sync with webAssetsCacheContentTypes in caddyConfigGenerate.ts.
const assetsCacheContentTypes = [
  "application/javascript*",
  "text/javascript*",
  "text/css*",
  "font/*",
  "application/font-*",
  "image/*",
  "audio/*",
  "video/*",
  "application/wasm",
  "application/json*",
]

const pagesControlDenial = staticRoutes.controlFileDenial

const dotfileDenial = staticRoutes.dotfileDenial

const staticRevalidateHandler = {
  handler: "headers",
  response: {
    require: { headers: { "Cache-Control": null } },
    set: { "Cache-Control": ["no-cache"] },
  },
}

const assetsCacheRequire = {
  status_code: [2],
  headers: { "Cache-Control": null, "Content-Type": assetsCacheContentTypes },
}

describe("caddyConfigGenerate", () => {
  test("generates active routes in deterministic domain order on HTTPS", () => {
    const projects = [
      caddyConfigGenerateFixtures.static,
      caddyConfigGenerateFixtures.catalogOnly,
      caddyConfigGenerateFixtures.disabled,
      caddyConfigGenerateFixtures.proxy,
    ]
    const result = caddyConfigGenerate(projects)

    expect(result.success).toBe(true)
    if (!result.success) return

    expect(result.data.apps.http.servers.srv0.listen).toEqual([":443"])
    expect(routesOf(result.data).map(hostOf)).toEqual([["demos.example"], ["opencode.example", "oc.example"]])
  })

  test("omits the disabled route but keeps its port reserved for allocation", () => {
    const projects = [caddyConfigGenerateFixtures.proxy, caddyConfigGenerateFixtures.disabled]
    const result = caddyConfigGenerate(projects)

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(JSON.stringify(result.data)).not.toContain("disabled.example")

    const next = projectPortNext(projects, { from: 3998, to: 3999 })
    expect(next).toMatchObject({ success: true, data: 3999 })
  })

  test("generates one independent route per canonical service", () => {
    const project = {
      schemaVersion: 2,
      owner: "leo",
      name: "multi-service",
      services: [
        {
          id: "api",
          units: ["multi-api.service"],
          caddy: { port: 4100, domains: ["api.example"], kind: "proxy", docs: false },
        },
        {
          id: "assets",
          units: ["multi-assets.service"],
          caddy: { port: 4101, domains: ["assets.example"], kind: "static", path: "/srv/assets", docs: false },
        },
      ],
    }
    const result = caddyConfigGenerate([project])

    expect(result.success).toBe(true)
    if (!result.success) return

    const routes = routesOf(result.data)
    expect(routes.map(hostOf)).toEqual([["api.example"], ["assets.example"]])

    const proxy = innerRoutesOf(routes[0]!).at(-1)!.handle as Array<Record<string, unknown>>
    expect(proxy[0]!.handler).toBe("encode")
    expect(proxy[1]!.handler).toBe("reverse_proxy")
    expect(proxy[1]!.upstreams).toEqual([{ dial: "localhost:4100" }])

    expect(innerRoutesOf(routes[1]!).slice(-3)).toEqual([
      staticRoutes.health,
      staticRoutes.assets("/srv/assets"),
      staticRoutes.general("/srv/assets"),
    ])
  })

  test("omits externally owned canonical services from Caddy routes", () => {
    const result = caddyConfigGenerate([
      {
        schemaVersion: 2,
        owner: "leo",
        name: "mixed-services",
        services: [
          {
            id: "api",
            ownership: "external",
            caddy: { port: 4100, domains: ["api.example"], docs: false },
          },
          {
            id: "web",
            ownership: "registry",
            caddy: { port: 4101, domains: ["web.example"], docs: false },
          },
        ],
      },
    ])

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(routesOf(result.data).map(hostOf)).toEqual([["web.example"]])
    expect(JSON.stringify(result.data)).not.toContain("api.example")
  })

  test("omits pages.dev domains from Caddy routes while retaining registry links", () => {
    const project = {
      schemaVersion: 2,
      owner: "leo",
      name: "pages-service",
      services: [
        {
          id: "web",
          ownership: "registry" as const,
          caddy: { port: 4100, domains: ["site.pages.dev", "site.example"], docs: false },
        },
      ],
    }
    const result = caddyConfigGenerate([project])

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(routesOf(result.data).map(hostOf)).toEqual([["site.example"]])
    expect(project.services[0]?.caddy?.domains).toEqual(["site.pages.dev", "site.example"])
  })

  test("rejects active domain collisions between canonical sibling services", () => {
    const result = caddyConfigGenerate([
      {
        schemaVersion: 2,
        owner: "leo",
        name: "multi-service",
        services: [
          { id: "api", caddy: { port: 4100, domains: ["shared.example"], docs: false } },
          { id: "worker", caddy: { port: 4101, domains: ["shared.example"], docs: false } },
        ],
      },
    ])

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.errorMessage).toContain("duplicate domain: shared.example")
  })

  test("uses a validated custom HTTPS listener", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxy], { httpsListener: ":8443" })

    expect(result.success).toBe(true)
    if (!result.success) return

    expect(result.data.apps.http.servers.srv0.listen).toEqual([":8443"])
  })

  test("keeps legacy locale domain ordering without mutating input", () => {
    const projects = [
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "owner-z",
        name: "same-domain-z",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["Alpha.example"] },
      },
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "owner-b",
        name: "same-domain-b",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["same-b.example"] },
      },
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "owner-a",
        name: "same-domain-a",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["same-a.example"] },
      },
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "owner-a",
        name: "lower-domain",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["alpha.example"] },
      },
    ]
    const original = structuredClone(projects)
    const result = caddyConfigGenerate(projects)

    expect(result.success).toBe(true)
    if (!result.success) return

    const routes = routesOf(result.data)
    expect(routes.map((route) => hostOf(route)[0])).toEqual([
      "alpha.example",
      "Alpha.example",
      "same-a.example",
      "same-b.example",
    ])
    expect(projects).toEqual(original)
  })

  test("uses owner and name as deterministic tie-breakers for equivalent domains", () => {
    const projects = [
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "owner-z",
        name: "owner-z-domain",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["é.example"] },
      },
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "owner-a",
        name: "owner-a-domain",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["e\u0301.example"] },
      },
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "same-owner",
        name: "z-name",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["Å.example"] },
      },
      {
        ...caddyConfigGenerateFixtures.proxy,
        owner: "same-owner",
        name: "a-name",
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, domains: ["A\u030a.example"] },
      },
    ]
    const result = caddyConfigGenerate(projects)

    expect(result.success).toBe(true)
    if (!result.success) return

    const hosts = routesOf(result.data).map((route) => hostOf(route)[0])
    expect(hosts.indexOf("e\u0301.example")).toBeLessThan(hosts.indexOf("é.example"))
    expect(hosts.indexOf("A\u030a.example")).toBeLessThan(hosts.indexOf("Å.example"))
  })

  test("generates the legacy proxy target and domains", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxy])

    expect(result.success).toBe(true)
    if (!result.success) return

    const route = routesOf(result.data)[0]!
    const proxy = innerRoutesOf(route)[0]!.handle as Array<Record<string, unknown>>
    expect(proxy[0]!.handler).toBe("headers")
    expect((proxy[0]!.response as { set: { Routed: string[] } }).set.Routed).toEqual(["4096"])

    const terminal = innerRoutesOf(route).at(-1)!.handle as Array<Record<string, unknown>>
    expect(terminal[0]).toEqual({
      handler: "encode",
      encodings: { zstd: {}, gzip: {} },
      prefer: ["zstd", "gzip"],
      minimum_length: 512,
    })
    expect(terminal[1]!.handler).toBe("reverse_proxy")
    expect(terminal[1]!.upstreams).toEqual([{ dial: "localhost:4096" }])
    expect(terminal[1]!.flush_interval).toBe(-1)
  })

  test("matches legacy internal and path-scoped OIDC route fixtures", () => {
    for (const [name, project] of Object.entries(caddyConfigOidcFixtures.projects)) {
      const result = caddyConfigGenerate([project], { oidc: caddyConfigOidcFixtures.options })

      expect(result.success).toBe(true)
      if (!result.success) continue
      expect(routesOf(result.data)[0]).toEqual(
        caddyConfigOidcFixtures.legacyRoutes[name as keyof typeof caddyConfigOidcFixtures.legacyRoutes],
      )
    }
  })

  test("protects static health with full and path-scoped OIDC gates", () => {
    for (const oidcPaths of [undefined, ["/__preview/*"]]) {
      const result = caddyConfigGenerate(
        [
          {
            ...caddyConfigGenerateFixtures.internalStatic,
            caddy: { ...caddyConfigGenerateFixtures.internalStatic.caddy, oidcPaths },
          },
        ],
        { oidc: caddyConfigOidcFixtures.options },
      )
      expect(result.success).toBe(true)
      if (!result.success) continue
      const inner = innerRoutesOf(routesOf(result.data)[0]!)
      if (oidcPaths === undefined) {
        expect((inner[1]!.handle as Array<{ handler: string }>)[0]!.handler).toBe("oidc")
        expect(
          inner.findIndex((route) => JSON.stringify(route.match) === JSON.stringify([{ path: ["/__preview/health"] }])),
        ).toBeGreaterThan(1)
      } else {
        const gate = inner.find((route) => JSON.stringify(route.match) === JSON.stringify([{ path: oidcPaths }]))!
        const routes = (gate.handle as Array<{ routes: Array<Record<string, unknown>> }>)[0]!.routes
        expect((routes[0]!.handle as Array<{ handler: string }>)[0]!.handler).toBe("oidc")
        expect(routes[1]!.match).toEqual([{ path: ["/__preview/health"] }])
        expect(inner.indexOf(gate)).toBeLessThan(
          inner.findIndex((route) => JSON.stringify(route.match) === JSON.stringify([{ path: ["/__preview/health"] }])),
        )
      }
    }
  })

  test("places a full internal gate before docs and path gates before the fallback", () => {
    const internal = caddyConfigGenerate(
      [
        {
          ...caddyConfigGenerateFixtures.proxyDocs,
          caddy: { ...caddyConfigGenerateFixtures.proxyDocs.caddy, access: "internal" },
        },
      ],
      { oidc: caddyConfigOidcFixtures.options },
    )
    const scoped = caddyConfigGenerate(
      [
        {
          ...caddyConfigGenerateFixtures.proxyDocs,
          caddy: { ...caddyConfigGenerateFixtures.proxyDocs.caddy, oidcPaths: ["/private/*"] },
        },
      ],
      { oidc: caddyConfigOidcFixtures.options },
    )

    expect(internal.success).toBe(true)
    expect(scoped.success).toBe(true)
    if (!internal.success || !scoped.success) return

    const internalInner = innerRoutesOf(routesOf(internal.data)[0]!)
    expect((internalInner[1]!.handle as Array<Record<string, unknown>>)[0]!.handler).toBe("oidc")
    expect(internalInner[2]!.group).toBe("docs")

    const scopedInner = innerRoutesOf(routesOf(scoped.data)[0]!)
    expect(scopedInner[1]!.group).toBe("docs")
    expect(scopedInner.at(-3)!.match).toEqual([{ path: ["/private/*"] }])
    expect(scopedInner.at(-2)!.match).toEqual([{ path: ["/assets/*"] }])
    expect(scopedInner.at(-1)!.match).toBeUndefined()
  })

  test("matches legacy OIDC behavior for empty, whitespace-only, and padded paths", () => {
    const accessValues = ["internal", "external"] as const
    const pathValues = [[], ["   "], [" /private/* "]] as const
    const projects = [caddyConfigGenerateFixtures.internalProxy, caddyConfigGenerateFixtures.internalStatic]

    for (const project of projects) {
      for (const access of accessValues) {
        for (const oidcPaths of pathValues) {
          const input = {
            ...project,
            caddy: { ...project.caddy, access, oidcPaths },
          }
          const normalized = projectNormalize(input)
          const direct = caddyConfigGenerate([input], { oidc: caddyConfigOidcFixtures.options })

          expect(normalized.success).toBe(true)
          expect(direct.success).toBe(true)
          if (!normalized.success || !direct.success) continue

          const normalizedConfig = caddyConfigGenerate([normalized.data], {
            oidc: caddyConfigOidcFixtures.options,
          })
          expect(normalizedConfig).toEqual(direct)

          if (oidcPaths.length === 0) {
            const omitted = caddyConfigGenerate(
              [
                {
                  ...project,
                  caddy: { ...project.caddy, access, oidcPaths: undefined },
                },
              ],
              { oidc: caddyConfigOidcFixtures.options },
            )
            expect(omitted.success).toBe(true)
            if (!omitted.success) continue
            expect(direct).toEqual(omitted)

            if (access === "internal") {
              const expectedName = project.caddy.kind === "proxy" ? "internalProxy" : "internalStatic"
              expect(routesOf(direct.data)[0]).toEqual(
                caddyConfigOidcFixtures.legacyRoutes[expectedName as "internalProxy" | "internalStatic"],
              )
            }
            continue
          }

          const oppositeAccess = access === "internal" ? "external" : "internal"
          const opposite = caddyConfigGenerate([{ ...input, caddy: { ...input.caddy, access: oppositeAccess } }], {
            oidc: caddyConfigOidcFixtures.options,
          })
          expect(opposite.success).toBe(true)
          if (!opposite.success) continue
          expect(opposite).toEqual(direct)

          const inner = innerRoutesOf(routesOf(direct.data)[0]!)
          const gate = inner.find((route) => JSON.stringify(route.match) === JSON.stringify([{ path: [...oidcPaths] }]))
          expect(JSON.stringify(gate)).toContain('"handler":"oidc"')
        }
      }
    }
  })

  test("serializes the validated OIDC provider configuration", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.internalProxy], {
      oidc: caddyConfigGenerateFixtures.oidcOptions,
    })

    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.apps.oidc).toEqual({
      providers: {
        zitadel: {
          issuer: "https://auth.example",
          client_id: "test-client",
          client_secret: "test-secret",
          scope: ["openid", "email", "profile"],
          username: "email",
          authenticators: {
            authenticators: [
              {
                authenticator: "cookie",
                name: "caddy",
                secret: "0123456789abcdef0123456789abcdef",
                max_age: "168h",
                redirect_url: "/oauth2/callback",
              },
            ],
          },
        },
      },
    })
  })

  test("does not gate internal or path-scoped routes when OIDC is missing", () => {
    for (const project of [caddyConfigGenerateFixtures.internalProxy, caddyConfigGenerateFixtures.pathProxy]) {
      const result = caddyConfigGenerate([project])

      expect(result.success).toBe(true)
      if (!result.success) continue
      expect(result.data.apps.oidc).toBeUndefined()
      expect(JSON.stringify(result.data)).not.toContain('"handler":"oidc"')
      expect(JSON.stringify(result.data)).not.toContain("/private/*")
    }
  })

  test("generates the legacy static root and file server", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static])

    expect(result.success).toBe(true)
    if (!result.success) return

    const route = routesOf(result.data)[0]!
    expect(innerRoutesOf(route)[0]!.handle).toEqual([
      {
        handler: "headers",
        response: { set: { Routed: ["static"] } },
      },
    ])
    const terminal = innerRoutesOf(route).at(-1)!
    expect(terminal.match).toBeUndefined()
    expect(terminal).toEqual(staticRoutes.general("/home/leo/projects/demos"))
  })

  test("preserves upstream headers and flush interval together", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxyHeaders])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    const proxy = inner.at(-1)!.handle as Array<Record<string, unknown>>
    expect(proxy[0]!.handler).toBe("encode")
    expect(proxy[1]!.handler).toBe("reverse_proxy")
    expect(proxy[1]!.headers).toEqual({
      request: {
        set: {
          Host: ["127.0.0.1:9119"],
          Origin: ["http://127.0.0.1:9119"],
        },
      },
    })
    expect(proxy[1]!.flush_interval).toBe(-1)
  })

  test("omits flush_interval and upstream headers when the legacy defaults are absent", () => {
    const project = {
      ...caddyConfigGenerateFixtures.proxy,
      caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, flushInterval: undefined },
    }
    const result = caddyConfigGenerate([project])

    expect(result.success).toBe(true)
    if (!result.success) return

    const proxy = innerRoutesOf(routesOf(result.data)[0]!).at(-1)!.handle as Array<Record<string, unknown>>
    expect(proxy[0]!.handler).toBe("encode")
    expect(proxy[1]!.flush_interval).toBeUndefined()
    expect(proxy[1]!.headers).toBeUndefined()
  })

  test("matches legacy Routed behavior for empty and whitespace overrides", () => {
    for (const routed of ["", "   "]) {
      const result = caddyConfigGenerate([
        {
          ...caddyConfigGenerateFixtures.proxy,
          caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, docs: false, routed },
        },
      ])

      expect(result.success).toBe(true)
      if (!result.success) continue

      const inner = innerRoutesOf(routesOf(result.data)[0]!)
      const headers = inner[0]!.handle as Array<{ response: { set: { Routed: string[] } } }>
      expect(headers[0]!.response.set.Routed).toEqual([routed])
    }
  })

  test("matches legacy docsPath behavior for empty and whitespace roots", () => {
    const cases = [
      { docsPath: "", root: "/home/leo/projects/startup/docs" },
      { docsPath: "   ", root: "   " },
    ]

    for (const { docsPath, root } of cases) {
      const result = caddyConfigGenerate([
        {
          ...caddyConfigGenerateFixtures.proxyDocs,
          caddy: { ...caddyConfigGenerateFixtures.proxyDocs.caddy, docsPath },
        },
      ])

      expect(result.success).toBe(true)
      if (!result.success) continue

      const docs = innerRoutesOf(routesOf(result.data)[0]!).filter((route) => route.group === "docs")
      const markdownHandlers = (
        docs[0]!.handle as Array<{ routes: Array<{ handle: Array<Record<string, unknown>> }> }>
      )[0]!.routes[0]!.handle
      expect(markdownHandlers[0]!.root).toBe(root)
    }
  })

  test("matches legacy browseTemplate behavior for empty and whitespace templates", () => {
    const cases = [
      { browseTemplate: "", browse: {} },
      { browseTemplate: "   ", browse: { template_file: "   " } },
    ]

    for (const { browseTemplate, browse } of cases) {
      const result = caddyConfigGenerate([
        {
          ...caddyConfigGenerateFixtures.static,
          caddy: { ...caddyConfigGenerateFixtures.static.caddy, browse: true, browseTemplate },
        },
      ])

      expect(result.success).toBe(true)
      if (!result.success) continue

      const inner = innerRoutesOf(routesOf(result.data)[0]!)
      expect(inner.at(-1)).toEqual(staticRoutes.general("/home/leo/projects/demos", { browse }))
      expect(inner.at(-2)).toEqual(staticRoutes.assets("/home/leo/projects/demos", { browse }))
    }
  })

  test("matches legacy empty staticAllow behavior without adding a deny route", () => {
    const result = caddyConfigGenerate([
      {
        ...caddyConfigGenerateFixtures.static,
        caddy: { ...caddyConfigGenerateFixtures.static.caddy, staticAllow: [] },
      },
    ])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner).toHaveLength(6)
    expect(inner[1]).toEqual(pagesControlDenial)
    expect(inner[2]).toEqual(dotfileDenial)
    expect(inner.slice(3)).toEqual([
      staticRoutes.health,
      staticRoutes.assets("/home/leo/projects/demos"),
      staticRoutes.general("/home/leo/projects/demos"),
    ])
  })

  test("generates docs routes with the legacy default root and handlers", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxyDocs])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner.map((route) => route.group ?? (route.handle ? "handle" : "match"))).toEqual([
      "handle",
      "docs",
      "docs",
      "handle",
      "handle",
    ])

    const docs = inner.filter((route) => route.group === "docs")
    const markdownMatch = docs[0]!.match as Array<{ path_regexp: { name: string; pattern: string } }>
    expect(markdownMatch[0]!.path_regexp).toEqual({
      name: "project_docs",
      pattern: "^/docs/((?:[A-Za-z0-9][A-Za-z0-9._-]*/)*[A-Za-z0-9][A-Za-z0-9._-]*\\.md)$",
    })
    const markdownHandlers = (docs[0]!.handle as Array<{ routes: Array<{ handle: unknown[] }> }>)[0]!.routes[0]!.handle
    expect(markdownHandlers?.[0]).toEqual({ handler: "vars", root: "/home/leo/projects/startup/docs" })
    expect(markdownHandlers?.[1]).toEqual({
      handler: "headers",
      response: {
        set: {
          "Content-Type": ["text/html; charset=utf-8"],
          "Content-Security-Policy": [
            "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; base-uri 'none'; form-action 'none'",
          ],
          "X-Content-Type-Options": ["nosniff"],
        },
      },
    })
    expect(markdownHandlers?.[2]).toEqual({ handler: "templates" })
    expect(markdownHandlers?.[3]).toMatchObject({ handler: "static_response" })

    const fallback = docs[1]!.match as Array<{ path: string[] }>
    expect(fallback[0]!.path).toEqual(["/docs", "/docs/*"])
    const fallbackHandler = (docs[1]!.handle as Array<{ routes: Array<{ handle: unknown[] }> }>)[0]!.routes[0]!.handle
    expect(fallbackHandler).toEqual([{ handler: "static_response", body: "Not found", status_code: 404 }])
  })

  test("uses an explicit docs path and the markdown template", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.staticFeatures])

    expect(result.success).toBe(true)
    if (!result.success) return

    const docs = innerRoutesOf(routesOf(result.data)[0]!).filter((route) => route.group === "docs")
    const markdownHandlers = (
      docs[0]!.handle as Array<{ routes: Array<{ handle: Array<Record<string, unknown>> }> }>
    )[0]!.routes[0]!.handle
    expect(markdownHandlers[0]!.root).toBe("/home/leo/docs/blue")
    expect(markdownHandlers[3]!.body).toContain('placeholder "http.regexp.project_docs.1"')
    expect(markdownHandlers[3]!.body).toContain("markdown (readFile $doc)")
  })

  test("applies the legacy proxy and disabled docs defaults before route generation", () => {
    const result = caddyConfigGenerate([
      {
        schemaVersion: 1,
        owner: "leo",
        name: "defaults",
        caddy: {
          port: 4000,
          domains: ["defaults.example"],
          path: "/home/leo/projects/defaults",
        },
      },
    ])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner.filter((route) => route.group === "docs")).toHaveLength(0)
    expect(inner.at(-1)!.handle).toEqual([
      {
        handler: "encode",
        encodings: { zstd: {}, gzip: {} },
        prefer: ["zstd", "gzip"],
        minimum_length: 512,
      },
      {
        handler: "reverse_proxy",
        upstreams: [{ dial: "localhost:4000" }],
        // Keeps WebSockets (Convex clients) alive across config reloads.
        stream_close_delay: "10m",
      },
    ])
  })

  test("preserves browse defaults and custom browse templates", () => {
    const defaultBrowse = {
      ...caddyConfigGenerateFixtures.static,
      caddy: { ...caddyConfigGenerateFixtures.static.caddy, browse: true },
    }
    const defaultResult = caddyConfigGenerate([defaultBrowse])
    expect(defaultResult.success).toBe(true)
    if (!defaultResult.success) return

    expect(innerRoutesOf(routesOf(defaultResult.data)[0]!).at(-1)).toEqual(
      staticRoutes.general("/home/leo/projects/demos", { browse: {} }),
    )

    const customResult = caddyConfigGenerate([caddyConfigGenerateFixtures.staticFeatures])
    expect(customResult.success).toBe(true)
    if (!customResult.success) return

    expect(innerRoutesOf(routesOf(customResult.data)[0]!).at(-1)).toEqual(
      staticRoutes.general("/home/leo/projects/blue", {
        browse: { template_file: "/home/leo/templates/browse.html" },
        spa: true,
      }),
    )
  })

  test("denies Pages control files on static routes but not proxies", () => {
    for (const [project, expected] of [
      [caddyConfigGenerateFixtures.static, true],
      [caddyConfigGenerateFixtures.proxy, false],
    ] as const) {
      const result = caddyConfigGenerate([project])
      expect(result.success).toBe(true)
      if (!result.success) continue
      const inner = innerRoutesOf(routesOf(result.data)[0]!)
      expect(inner.some((route) => JSON.stringify(route) === JSON.stringify(pagesControlDenial))).toBe(expected)
      if (expected)
        expect(
          inner.indexOf(inner.find((route) => JSON.stringify(route) === JSON.stringify(pagesControlDenial))!),
        ).toBeLessThan(inner.findIndex((route) => JSON.stringify(route).includes("file_server")))
    }
  })

  test("denies dot-segments on every static route except /.well-known, before any file server", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner).toContainEqual(dotfileDenial)
    const fileServerIndex = inner.findIndex((route) => JSON.stringify(route).includes("file_server"))
    expect(inner.indexOf(dotfileDenial)).toBeLessThan(fileServerIndex)
  })

  test("keeps static allowlist after the dotfile denial", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.staticFeatures])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner[1]).toEqual(pagesControlDenial)
    expect(inner[4]).toEqual(dotfileDenial)
    expect(inner[5]).toEqual({
      match: [{ not: [{ path: ["/README.md"] }, { path: ["/data/*"] }] }],
      handle: [
        {
          handler: "static_response",
          body: "Only markdown and YAML files are accessible",
          status_code: 403,
        },
      ],
    })
    const browse = { template_file: "/home/leo/templates/browse.html" }
    expect(inner.slice(6)).toEqual([
      staticRoutes.health,
      staticRoutes.assets("/home/leo/projects/blue", { browse, spa: true }),
      staticRoutes.general("/home/leo/projects/blue", { browse, spa: true }),
    ])
  })

  test("adds the explicit Routed response value without changing static handler order", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.staticFeatures])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner[0]!.handle).toEqual([
      {
        handler: "headers",
        response: { set: { Routed: ["blue-static"] } },
      },
    ])
    expect((inner.at(-1)!.handle as Array<Record<string, unknown>>).map((handler) => handler.handler)).toEqual([
      "encode",
      "headers",
      "vars",
      "subroute",
    ])
  })

  test("does not add SPA matchers or rewrites to non-SPA static projects", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static])

    expect(result.success).toBe(true)
    if (!result.success) return

    const terminal = innerRoutesOf(routesOf(result.data)[0]!).at(-1)!
    expect(terminal.match).toBeUndefined()
    expect(terminal).toEqual(staticRoutes.general("/home/leo/projects/demos"))
    // Clean URLs and 404.html only: nothing ever falls back to /index.html.
    expect(JSON.stringify(terminal)).not.toContain('"try_files":["/index.html"]')
    expect(JSON.stringify(terminal)).not.toContain('"uri":"/index.html"')
  })

  test("skips docs routes when docs are enabled but no docs root exists", () => {
    const project = {
      ...caddyConfigGenerateFixtures.proxyDocs,
      caddy: { ...caddyConfigGenerateFixtures.proxyDocs.caddy, path: "" },
    }
    const result = caddyConfigGenerate([project])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner.some((route) => route.group === "docs")).toBe(false)
  })

  test("redirect kind answers every path and query with a 308 to the target, keeping the request URI", () => {
    const redirect = {
      ...caddyConfigGenerateFixtures.proxy,
      name: "opencode-alias",
      caddy: {
        ...caddyConfigGenerateFixtures.proxy.caddy,
        kind: "redirect",
        domains: ["alias.example"],
        redirectTo: "https://opencode.example/",
      },
    }
    const result = caddyConfigGenerate([redirect])

    expect(result.success).toBe(true)
    if (!result.success) return

    const route = routesOf(result.data)[0]!
    expect(hostOf(route)).toEqual(["alias.example"])
    expect(route.handle).toEqual([
      {
        handler: "static_response",
        status_code: 308,
        headers: { Location: ["https://opencode.example{http.request.uri}"] },
      },
    ])
  })

  test("rejects a static project without a root path", () => {
    const project = {
      ...caddyConfigGenerateFixtures.static,
      caddy: { ...caddyConfigGenerateFixtures.static.caddy, path: "" },
    }
    const result = caddyConfigGenerate([project])

    expect(result.success).toBe(false)
    if (result.success) return
    expect(result.errorMessage).toContain("static project requires path")
  })

  test("returns failed Results for null and malformed projects without throwing", () => {
    const malformedProjects: unknown[] = [
      null,
      {},
      [null],
      [{ ...caddyConfigGenerateFixtures.proxy, caddy: "invalid" }],
    ]

    for (const projects of malformedProjects) {
      let result: ReturnType<typeof caddyConfigGenerate> | undefined
      expect(() => {
        result = caddyConfigGenerate(projects)
      }).not.toThrow()
      expect(result?.success).toBe(false)
    }
  })

  test("returns failed Results for null and malformed options without throwing", () => {
    const malformedOptions: unknown[] = [null, { httpsListener: 8443 }, { httpsListener: ":0" }, { unexpected: true }]

    for (const options of malformedOptions) {
      let result: ReturnType<typeof caddyConfigGenerate> | undefined
      expect(() => {
        result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxy], options)
      }).not.toThrow()
      expect(result?.success).toBe(false)
    }
  })

  test("returns a sanitized failed Result for a throwing project getter", () => {
    const project = {
      ...caddyConfigGenerateFixtures.proxy,
      caddy: {
        ...caddyConfigGenerateFixtures.proxy.caddy,
        get headerUp(): Record<string, string> {
          throw new Error("secret project getter")
        },
      },
    }

    let result: ReturnType<typeof caddyConfigGenerate> | undefined
    expect(() => {
      result = caddyConfigGenerate([project])
    }).not.toThrow()
    expect(result?.success).toBe(false)
    if (!result || result.success) return
    expect(result.errorMessage).toBe("invalid Caddy generation input")
    expect(result.errorMessage).not.toContain("secret project getter")
  })

  test("returns a sanitized failed Result for a throwing options proxy", () => {
    const options = new Proxy(
      { httpsListener: ":8443" },
      {
        ownKeys() {
          throw new Error("secret options proxy")
        },
      },
    )

    let result: ReturnType<typeof caddyConfigGenerate> | undefined
    expect(() => {
      result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxy], options)
    }).not.toThrow()
    expect(result?.success).toBe(false)
    if (!result || result.success) return
    expect(result.errorMessage).toBe("invalid Caddy generation input")
    expect(result.errorMessage).not.toContain("secret options proxy")
  })

  test("encodes proxy responses and caches /assets/* only for successful asset responses", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxy])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner).toHaveLength(3)
    expect(inner.at(-2)).toEqual({
      match: [{ path: ["/assets/*"] }],
      handle: [
        {
          handler: "encode",
          encodings: { zstd: {}, gzip: {} },
          prefer: ["zstd", "gzip"],
          minimum_length: 512,
        },
        {
          handler: "headers",
          response: {
            require: assetsCacheRequire,
            set: { "Cache-Control": ["public, max-age=31536000, immutable"] },
          },
        },
        {
          handler: "reverse_proxy",
          upstreams: [{ dial: "localhost:4096" }],
          stream_close_delay: "10m",
          flush_interval: -1,
        },
      ],
    })

    const fallback = inner.at(-1)!.handle as Array<Record<string, unknown>>
    expect(fallback.map((handler) => handler.handler)).toEqual(["encode", "reverse_proxy"])
    expect(JSON.stringify(fallback)).not.toContain("Cache-Control")
  })

  test("encodes static responses and keeps /assets/* out of the SPA fallback", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.staticFeatures])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    const assets = inner.at(-2)!
    expect(assets.match).toEqual([{ path: ["/assets/*"] }])
    expect((assets.handle as Array<Record<string, unknown>>).map((handler) => handler.handler)).toEqual([
      "encode",
      "headers",
      "headers",
      "vars",
      "subroute",
    ])
    // The SPA fallback lives only on the general route.
    expect(JSON.stringify(assets)).not.toContain("index.html")
    expect(JSON.stringify(inner.at(-1))).toContain('"uri":"/index.html"')
    expect(JSON.stringify(inner.at(-1))).not.toContain("immutable")
  })

  test("static general route revalidates with no-cache only when Cache-Control is absent", () => {
    for (const project of [caddyConfigGenerateFixtures.staticFeatures]) {
      const result = caddyConfigGenerate([project])
      expect(result.success).toBe(true)
      if (!result.success) return

      const inner = innerRoutesOf(routesOf(result.data)[0]!)
      const general = inner.at(-1)!
      const handlers = general.handle as Array<Record<string, unknown>>
      expect(handlers.map((handler) => handler.handler)).toEqual(["encode", "headers", "vars", "subroute"])
      expect(handlers[1]).toEqual(staticRevalidateHandler)
      expect(JSON.stringify(handlers[3])).toContain("try_files")
      // No status/content-type filter: HTML, SPA fallback and data files all revalidate.
      expect(JSON.stringify(handlers[1])).not.toContain("status_code")
      // The asset route revalidates too, but its immutable header runs first
      // (inner wrapper) on 2xx assets, so no-cache only covers misses.
      const assetsHandlers = inner.at(-2)!.handle as Array<Record<string, unknown>>
      expect(assetsHandlers[1]).toEqual(staticRevalidateHandler)
      expect(JSON.stringify(assetsHandlers[2])).toContain("immutable")
    }
  })

  test("proxy routes never get the static no-cache header", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.proxy])
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(JSON.stringify(result.data)).not.toContain("no-cache")
  })

  test("missing /assets/* can neither match the immutable header nor the SPA fallback", () => {
    for (const project of [caddyConfigGenerateFixtures.proxy, caddyConfigGenerateFixtures.staticFeatures]) {
      const result = caddyConfigGenerate([project])

      expect(result.success).toBe(true)
      if (!result.success) continue

      const inner = innerRoutesOf(routesOf(result.data)[0]!)
      // Exactly one immutable route per site, matched on the path alone.
      const assets = inner.filter((route) => JSON.stringify(route.handle).includes("max-age=31536000, immutable"))
      expect(assets).toHaveLength(1)
      expect(assets[0]!.match).toEqual([{ path: ["/assets/*"] }])

      const cacheHandler = (assets[0]!.handle as Array<Record<string, unknown>>).find((handler) =>
        JSON.stringify(handler).includes("immutable"),
      )!
      expect(cacheHandler.handler).toBe("headers")
      const require = (cacheHandler.response as Record<string, unknown>).require as Record<string, unknown>
      // 2xx only, so 404s never match; HTML fallbacks fail the allowlist.
      expect(require.status_code).toEqual([2])
      const headers = require.headers as Record<string, unknown>
      expect(headers["Cache-Control"]).toBeNull()
      const contentTypes = headers["Content-Type"] as string[]
      expect(contentTypes).toEqual(assetsCacheContentTypes)
      expect(contentTypes.some((value) => value.includes("html"))).toBe(false)

      // The asset route never tries index.html, so a missing chunk 404s
      // (404.html with status 404 on static sites) instead of serving the SPA shell.
      expect(JSON.stringify(assets[0]!.match)).not.toContain("try_files")
      expect(JSON.stringify(assets[0]!.handle)).not.toContain("index.html")
      if (project.caddy.kind === "static") {
        expect(assets[0]).toEqual(
          staticRoutes.assets("/home/leo/projects/blue", {
            browse: { template_file: "/home/leo/templates/browse.html" },
            spa: true,
          }),
        )
      }
    }
  })

  test("keeps the OIDC path gate ahead of the /assets/* cache route", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.pathProxy], {
      oidc: caddyConfigOidcFixtures.options,
    })

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    expect(inner).toHaveLength(4)
    expect(inner[1]!.match).toEqual([{ path: ["/private/*", "/admin"] }])
    expect(JSON.stringify(inner[1])).toContain('"handler":"oidc"')
    expect(inner[2]!.match).toEqual([{ path: ["/assets/*"] }])
    expect(JSON.stringify(inner[2])).not.toContain('"handler":"oidc"')
    expect(inner.at(-1)!.match).toBeUndefined()
  })

  test("preserves reserved upstream header names without prototype pollution", () => {
    const inherited = { inherited: "drop", polluted: "drop" }
    const headerUp = Object.create(inherited) as Record<string, string>
    headerUp.Host = "good"
    Object.defineProperty(headerUp, "constructor", { enumerable: true, value: "constructor-value" })
    Object.defineProperty(headerUp, "prototype", { enumerable: true, value: "prototype-value" })
    Object.defineProperty(headerUp, "__proto__", { enumerable: true, value: "dunder-value" })

    const result = caddyConfigGenerate([
      {
        ...caddyConfigGenerateFixtures.proxy,
        caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, docs: false, headerUp },
      },
    ])

    expect(result.success).toBe(true)
    if (!result.success) return

    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    const proxy = inner.at(-1)!.handle as Array<Record<string, unknown>>
    const set = (proxy[1]!.headers as { request: { set: Record<string, string[]> } }).request.set
    expect(Object.keys(set)).toEqual(["Host", "constructor", "prototype", "__proto__"])
    expect(set).toEqual(
      Object.fromEntries([
        ["Host", ["good"]],
        ["constructor", ["constructor-value"]],
        ["prototype", ["prototype-value"]],
        ["__proto__", ["dunder-value"]],
      ]),
    )
    expect(Object.getPrototypeOf(set)).toBe(Object.prototype)
    expect("inherited" in set).toBe(false)
    expect("polluted" in set).toBe(false)
  })
})

describe("caddyConfigGenerate Pages rules", () => {
  const root = "/home/leo/projects/demos"
  const rules = {
    redirects: [{ from: "/old", to: "/new", status: 301 as const }],
    headers: [{ pattern: "/assets/*", set: [["X-A", "1"]] as Array<[string, string]>, detach: [] }],
  }

  test("orders control-file and dotfile denies, health, redirects, headers, then static handling", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static], {}, new Map([[root, rules]]))
    expect(result.success).toBe(true)
    if (!result.success) return
    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    const pages = caddyPagesRoutes(rules)
    expect(inner.slice(1)).toEqual([
      pagesControlDenial,
      dotfileDenial,
      staticRoutes.health,
      ...pages.redirects,
      staticRoutes.assets(root, { pagesHeaders: pages.headers }),
      staticRoutes.general(root, { pagesHeaders: pages.headers }),
    ])
    // The 404 page and the bare fallback never get `_headers`.
    const fileRoutes = (
      staticRoutes.general(root, { pagesHeaders: pages.headers }).handle as Array<{ routes?: unknown[] }>
    )
      .at(-1)!
      .routes!.map((route) => JSON.stringify(route))
    expect(fileRoutes.filter((route) => route.includes("pages_h0"))).toHaveLength(1)
    expect(fileRoutes.find((route) => route.includes("/404.html"))).not.toContain("pages_h0")
  })

  test("applies rules only to the matching static root and never to proxies", () => {
    const result = caddyConfigGenerate(
      [caddyConfigGenerateFixtures.static, caddyConfigGenerateFixtures.proxyHeaders],
      {},
      new Map([["/somewhere/else", rules]]),
    )
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(JSON.stringify(result.data)).not.toContain("pages_r0")
    const withRules = caddyConfigGenerate(
      [caddyConfigGenerateFixtures.static, caddyConfigGenerateFixtures.proxyHeaders],
      {},
      new Map([[root, rules]]),
    )
    expect(withRules.success).toBe(true)
    if (!withRules.success) return
    const serialized = routesOf(withRules.data).map((route) => JSON.stringify(route))
    expect(serialized.filter((route) => route.includes("pages_r0"))).toHaveLength(1)
    expect(serialized.find((route) => route.includes("pages_r0"))).toContain(root)
  })

  test("serves Pages rules inside path-scoped OIDC gates too", () => {
    const result = caddyConfigGenerate(
      [
        {
          ...caddyConfigGenerateFixtures.internalStatic,
          caddy: { ...caddyConfigGenerateFixtures.internalStatic.caddy, oidcPaths: ["/__preview/*"] },
        },
      ],
      { oidc: caddyConfigOidcFixtures.options },
      new Map([[caddyConfigGenerateFixtures.internalStatic.caddy.path, rules]]),
    )
    expect(result.success).toBe(true)
    if (!result.success) return
    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    const gate = inner.find((route) => JSON.stringify(route.match) === JSON.stringify([{ path: ["/__preview/*"] }]))!
    const gated = (gate.handle as Array<{ routes: Array<Record<string, unknown>> }>)[0]!.routes
    const pages = caddyPagesRoutes(rules)
    const served = [
      staticRoutes.health,
      ...pages.redirects,
      staticRoutes.assets(caddyConfigGenerateFixtures.internalStatic.caddy.path, {
        pagesHeaders: pages.headers,
        browse: {},
      }),
      staticRoutes.general(caddyConfigGenerateFixtures.internalStatic.caddy.path, {
        pagesHeaders: pages.headers,
        browse: {},
      }),
    ]
    expect(gated.slice(1)).toEqual(served)
    expect(inner.slice(-4)).toEqual(served)
  })
})

describe("caddyConfigGenerate static Pages URL handling", () => {
  function generalSubroutes(spa: boolean): Array<Record<string, unknown>> {
    const project = {
      ...caddyConfigGenerateFixtures.static,
      caddy: { ...caddyConfigGenerateFixtures.static.caddy, spa },
    }
    const result = caddyConfigGenerate([project])
    if (!result.success) throw new Error(result.errorMessage)
    const general = innerRoutesOf(routesOf(result.data)[0]!).at(-1)!
    return (general.handle as Array<{ handler: string; routes?: Array<Record<string, unknown>> }>).at(-1)!.routes!
  }

  test("redirects trailing slashes before serving files, never on /assets/*", () => {
    const routes = generalSubroutes(false)
    expect(JSON.stringify(routes[2])).toContain("pages_slash")
    expect(JSON.stringify(routes[2])).toContain('"status_code":308')
    expect(JSON.stringify(routes[3])).toContain('"Location":["{http.request.uri.path}/"]')
    expect(JSON.stringify(routes[4]!.match)).toContain("{http.request.uri.path}.html")
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static])
    if (!result.success) throw new Error(result.errorMessage)
    const assets = innerRoutesOf(routesOf(result.data)[0]!).at(-2)!
    expect(assets.match).toEqual([{ path: ["/assets/*"] }])
    expect(JSON.stringify(assets)).not.toContain("pages_slash")
  })

  test("trailing-slash capture never yields a protocol-relative Location", () => {
    const pattern = /^(\/[^/]+(?:\/[^/]+)*)\/$/
    expect(pattern.exec("/datenschutz/")?.[1]).toBe("/datenschutz")
    expect(pattern.exec("/a/b/")?.[1]).toBe("/a/b")
    expect(pattern.exec("//evil.example/")).toBeNull()
    expect(pattern.exec("/")).toBeNull()
  })

  test("SPA fallback serves dotted routes but not asset-looking paths", () => {
    const spa = generalSubroutes(true).find((route) => JSON.stringify(route.handle).includes('"uri":"/index.html"'))!
    const pattern = (spa.match as Array<{ not: Array<{ path_regexp: { pattern: string } }> }>)[0]!.not[0]!.path_regexp
      .pattern
    const regex = new RegExp(pattern.replace("(?i)", ""), "i")
    for (const path of ["/views/Report v1.2", "/user/john.doe", "/v1.2/report", "/a"])
      expect(regex.test(path)).toBe(false)
    for (const path of [
      "/app.js",
      "/x/style.CSS",
      "/a.map",
      "/logo.png",
      "/f.woff2",
      "/data.json",
      "/robots.txt",
      "/s.xml",
    ])
      expect(regex.test(path)).toBe(true)
  })
})

describe("caddyConfigGenerate static .html canonicalization and 404 caching", () => {
  test("canonicalizes .html first on both static routes, only for existing files and never after a rewrite", () => {
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static])
    if (!result.success) throw new Error(result.errorMessage)
    const inner = innerRoutesOf(routesOf(result.data)[0]!)
    for (const route of inner.slice(-2)) {
      const routes = (route.handle as Array<{ routes?: Array<Record<string, unknown>> }>).at(-1)!.routes!
      const [index, html] = routes.map((entry) => JSON.stringify(entry))
      expect(index).toContain("pages_index")
      expect(html).toContain("pages_html")
      for (const serialized of [index, html]) {
        expect(serialized).toContain('"try_files":["{http.request.uri.path}"]')
        expect(serialized).toContain('"not":[{"vars":{"pages_rewritten":["1"]}}')
        expect(serialized).toContain('"status_code":308')
      }
    }
  })

  test("canonical captures keep the query-free path and never yield a protocol-relative Location", () => {
    const index = /^((?:\/[^/]+)*)\/index\.html$/
    const html = /^(\/(?:[^/]+\/)*[^/]+)\.html$/
    expect(index.exec("/index.html")?.[1]).toBe("")
    expect(index.exec("/foo/bar/index.html")?.[1]).toBe("/foo/bar")
    expect(index.exec("//evil.example/index.html")).toBeNull()
    expect(html.exec("/datenschutz.html")?.[1]).toBe("/datenschutz")
    expect(html.exec("/a/b.html")?.[1]).toBe("/a/b")
    expect(html.exec("//evil.example.html")).toBeNull()
    expect(html.exec("/.html")).toBeNull()
  })

  test("static 404s are no-store without _headers; proxies keep their plain dotfile 404", () => {
    const rules = {
      redirects: [],
      headers: [{ pattern: "/*", set: [["X-A", "1"]] as Array<[string, string]>, detach: [] }],
    }
    const root = caddyConfigGenerateFixtures.static.caddy.path
    const result = caddyConfigGenerate([caddyConfigGenerateFixtures.static], {}, new Map([[root, rules]]))
    if (!result.success) throw new Error(result.errorMessage)
    const general = innerRoutesOf(routesOf(result.data)[0]!).at(-1)!
    const routes = (general.handle as Array<{ routes?: Array<Record<string, unknown>> }>).at(-1)!.routes!
    const notFoundPage = routes.find((route) => JSON.stringify(route).includes('"/404.html"'))!
    expect(notFoundPage.handle).toEqual([
      { handler: "rewrite", uri: "/404.html" },
      { handler: "headers", response: { set: { "Cache-Control": ["no-store"] } } },
      { handler: "file_server", status_code: 404 },
    ])
    expect(routes.at(-1)).toEqual({ handle: [staticRoutes.notFound()] })
    expect(JSON.stringify(routes.slice(-2))).not.toContain("pages_h0")
    const proxies = Object.values(caddyConfigGenerateFixtures).filter(
      (project) => (project as { caddy?: { kind?: string } }).caddy?.kind === "proxy",
    )
    const dotfileProxy = {
      ...caddyConfigGenerateFixtures.proxy,
      caddy: { ...caddyConfigGenerateFixtures.proxy.caddy, denyDotfiles: true },
    }
    const dotfileGenerated = caddyConfigGenerate([dotfileProxy])
    if (!dotfileGenerated.success) throw new Error(dotfileGenerated.errorMessage)
    expect(innerRoutesOf(routesOf(dotfileGenerated.data)[0]!)).toContainEqual({
      match: staticRoutes.dotfileDenial.match,
      handle: [{ handler: "static_response", body: "Not found", status_code: 404 }],
    })
    for (const project of proxies) {
      const generated = caddyConfigGenerate([project])
      if (!generated.success) throw new Error(generated.errorMessage)
      expect(JSON.stringify(generated.data)).not.toContain("no-store")
    }
  })
})
