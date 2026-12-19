import { describe, expect, test } from "bun:test"
import { caddyPagesHeadersParse } from "./caddyPagesHeadersParse.js"
import { caddyPagesPatternCompile } from "./caddyPagesPatternCompile.js"
import { caddyPagesRedirectsParse } from "./caddyPagesRedirectsParse.js"
import { caddyPagesRoutes } from "./caddyPagesRoutes.js"

const notRewritten = { not: [{ vars: { pages_rewritten: ["1"] } }] }
const queryRoute = {
  match: [{ vars_regexp: { "{http.request.uri.query}": { pattern: "." } } }],
  handle: [{ handler: "vars", pages_query: "?{http.request.uri.query}" }],
}

describe("caddyPagesPatternCompile", () => {
  test("compiles literal, splat and placeholder patterns to anchored RE2", () => {
    expect(caddyPagesPatternCompile("/a.b/c+d")).toEqual({ regex: "^/a\\.b/c\\+d$", names: [], dynamic: false })
    expect(caddyPagesPatternCompile("/ifa2026*")).toEqual({
      regex: "^/ifa2026(?P<splat>.*)$",
      names: ["splat"],
      dynamic: true,
    })
    expect(caddyPagesPatternCompile("/blog/:year/:slug/*")).toEqual({
      regex: "^/blog/(?P<year>[^/]+)/(?P<slug>[^/]+)/(?P<splat>.*)$",
      names: ["year", "slug", "splat"],
      dynamic: true,
    })
    expect(caddyPagesPatternCompile("/time:12")?.regex).toBe("^/time:12$")
  })

  test("rejects unsafe or unsupported patterns", () => {
    for (const pattern of ["a", "https://x/*", "/a?b", "/a#b", "/a b", "/{env.HOME}", "/a\\b", "/*/*", "/:splat"]) {
      expect(caddyPagesPatternCompile(pattern)).toBeUndefined()
    }
  })
})

describe("caddyPagesRoutes", () => {
  test("renders nothing without rules", () => {
    expect(caddyPagesRoutes(undefined)).toEqual([])
    expect(caddyPagesRoutes({ redirects: [], headers: [] })).toEqual([])
  })

  test("renders redirects in file order: 3xx static responses keeping the query, 200 rewrites", () => {
    const { redirects } = caddyPagesRedirectsParse(
      [
        "/leistungen/online-marketing/linkedin-ads /leistungen/online-marketing/social-media-advertising 301",
        "/en/courses/* /de/kurse/:splat 301",
        "/preise/design-video https://contentoren.de/preise#design-video 301",
        "/customers/* /spa 200",
        "/u/:id /users/:id?tab=:other 302",
        "/x /y{env.HOME} 307",
      ].join("\n"),
    )
    expect(caddyPagesRoutes({ redirects, headers: [] })).toEqual([
      {
        handle: [
          {
            handler: "subroute",
            routes: [
              queryRoute,
              {
                match: [
                  {
                    ...notRewritten,
                    path_regexp: { name: "pages_r0", pattern: "^/leistungen/online-marketing/linkedin-ads$" },
                  },
                ],
                handle: [
                  {
                    handler: "static_response",
                    status_code: 301,
                    headers: {
                      Location: ["/leistungen/online-marketing/social-media-advertising{http.vars.pages_query}"],
                    },
                  },
                ],
              },
              {
                match: [{ ...notRewritten, path_regexp: { name: "pages_r1", pattern: "^/en/courses/(?P<splat>.*)$" } }],
                handle: [
                  {
                    handler: "static_response",
                    status_code: 301,
                    headers: { Location: ["/de/kurse/{http.regexp.pages_r1.splat}{http.vars.pages_query}"] },
                  },
                ],
              },
              {
                match: [{ ...notRewritten, path_regexp: { name: "pages_r2", pattern: "^/preise/design-video$" } }],
                handle: [
                  {
                    handler: "static_response",
                    status_code: 301,
                    headers: { Location: ["https://contentoren.de/preise#design-video"] },
                  },
                ],
              },
              {
                match: [{ ...notRewritten, path_regexp: { name: "pages_r3", pattern: "^/customers/(?P<splat>.*)$" } }],
                handle: [
                  { handler: "vars", pages_rewritten: "1" },
                  { handler: "rewrite", uri: "/spa" },
                ],
              },
              {
                match: [{ ...notRewritten, path_regexp: { name: "pages_r4", pattern: "^/u/(?P<id>[^/]+)$" } }],
                handle: [
                  {
                    handler: "static_response",
                    status_code: 302,
                    headers: { Location: ["/users/{http.regexp.pages_r4.id}?tab=:other"] },
                  },
                ],
              },
              {
                match: [{ ...notRewritten, path_regexp: { name: "pages_r5", pattern: "^/x$" } }],
                handle: [
                  {
                    handler: "static_response",
                    status_code: 307,
                    headers: { Location: ["/y\\{env.HOME\\}{http.vars.pages_query}"] },
                  },
                ],
              },
            ],
          },
        ],
      },
    ])
  })

  test("omits the query route when every rule is a rewrite", () => {
    const routes = caddyPagesRoutes({ redirects: [{ from: "/app/*", to: "/spa", status: 200 }], headers: [] })
    const subroute = (routes[0]!.handle as Array<{ routes: unknown[] }>)[0]!
    expect(subroute.routes).toHaveLength(1)
  })

  test("renders header rules matched on the original path: immediate add, deferred detach", () => {
    const { headers } = caddyPagesHeadersParse(
      [
        "/assets/*",
        "  Cache-Control: public, max-age=31536000, immutable",
        "  Link: </a.css>; rel=preload",
        "  Link: </b.css>; rel=preload",
        "  ! ETag",
        "/users/:id",
        "  X-User: :id {x}",
        "/no-set",
        "  ! Server",
      ].join("\n"),
    )
    expect(caddyPagesRoutes({ redirects: [], headers })).toEqual([
      {
        handle: [
          {
            handler: "subroute",
            routes: [
              {
                match: [
                  {
                    vars_regexp: {
                      "{http.request.orig_uri.path}": { name: "pages_h0", pattern: "^/assets/(?P<splat>.*)$" },
                    },
                  },
                ],
                handle: [
                  {
                    handler: "headers",
                    response: {
                      add: {
                        "Cache-Control": ["public, max-age=31536000, immutable"],
                        Link: ["</a.css>; rel=preload", "</b.css>; rel=preload"],
                      },
                    },
                  },
                  { handler: "headers", response: { deferred: true, delete: ["ETag"] } },
                ],
              },
              {
                match: [
                  {
                    vars_regexp: {
                      "{http.request.orig_uri.path}": { name: "pages_h1", pattern: "^/users/(?P<id>[^/]+)$" },
                    },
                  },
                ],
                handle: [
                  {
                    handler: "headers",
                    response: { add: { "X-User": ["{http.regexp.pages_h1.id} \\{x\\}"] } },
                  },
                ],
              },
              {
                match: [
                  { vars_regexp: { "{http.request.orig_uri.path}": { name: "pages_h2", pattern: "^/no-set$" } } },
                ],
                handle: [{ handler: "headers", response: { deferred: true, delete: ["Server"] } }],
              },
            ],
          },
        ],
      },
    ])
  })
})
