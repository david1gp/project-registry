import * as a from "valibot"
import { createResult, createResultError, type Result } from "#result"
import { projectAccessLogCaddyRetention } from "../access-log/projectAccessLogCaddyRetention.js"
import { projectAccessLogId } from "../access-log/projectAccessLogId.js"
import { projectAccessLogPath } from "../access-log/projectAccessLogPath.js"
import type { ProjectCaddy } from "../project/projectCaddySchema.js"
import type { ProjectCanonical } from "../project/projectCanonicalSchema.js"
import { projectLocalCaddyEntries } from "../project/projectLocalCaddyEntries.js"
import { projectMigrate } from "../project/projectMigrate.js"
import type { CaddyConfig } from "./CaddyConfig.js"
import type { CaddyPagesRules } from "./CaddyPagesRules.js"
import type { CaddyConfigOptions, OidcOptions } from "./caddyConfigOptionsSchema.js"
import { caddyConfigOptionsSchema } from "./caddyConfigOptionsSchema.js"
import { caddyDocsTemplate } from "./caddyDocsTemplate.js"
import { caddyPagesRewrittenVar } from "./caddyPagesRewrittenVar.js"
import { caddyPagesRoutes } from "./caddyPagesRoutes.js"
import { caddyProxyStreamCloseDelay } from "./caddyProxyStreamCloseDelay.js"

type CaddyProject = ProjectCanonical

type CaddyPagesRulesByRoot = ReadonlyMap<string, CaddyPagesRules>

type CaddyProjectRoute = {
  project: CaddyProject
  serviceId?: string
  caddy: ProjectCaddy
}

function projectsParse(projects: unknown): Result<CaddyProject[]> {
  const op = "caddyConfigGenerate"
  if (!Array.isArray(projects)) return createResultError(op, "invalid projects: expected an array")

  const parsed: CaddyProject[] = []
  for (const project of projects) {
    const migrated = projectMigrate(project)
    if (!migrated.success) return createResultError(op, `invalid projects: ${migrated.errorMessage}`)
    parsed.push(migrated.data)
  }
  return createResult(parsed)
}

function projectRoutes(project: CaddyProject): CaddyProjectRoute[] {
  return projectLocalCaddyEntries(project).map((entry) => ({ project, serviceId: entry.serviceId, caddy: entry.caddy }))
}

function stringCompare(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function projectRouteIsActive(route: CaddyProjectRoute): boolean {
  return !route.caddy.disabled
}

function projectRouteNetworkVisibility(route: CaddyProjectRoute): "public" | "private" {
  return route.caddy.networkVisibility ?? "public"
}

function projectRouteIsVisible(route: CaddyProjectRoute, networkVisibility: "public" | "private"): boolean {
  return projectRouteNetworkVisibility(route) === networkVisibility
}

function projectRouteDomain(route: CaddyProjectRoute): string {
  return route.caddy.domains[0] ?? route.project.name
}

function activeProjectRoutes(
  projects: readonly CaddyProject[],
  networkVisibility: "public" | "private",
): CaddyProjectRoute[] {
  return projects
    .flatMap(projectRoutes)
    .filter((route) => projectRouteIsActive(route) && projectRouteIsVisible(route, networkVisibility))
    .sort((left, right) => {
      const domainOrder = projectRouteDomain(left).localeCompare(projectRouteDomain(right))
      if (domainOrder !== 0) return domainOrder

      const ownerOrder = stringCompare(left.project.owner, right.project.owner)
      if (ownerOrder !== 0) return ownerOrder
      const nameOrder = stringCompare(left.project.name, right.project.name)
      if (nameOrder !== 0) return nameOrder
      return stringCompare(left.serviceId ?? "", right.serviceId ?? "")
    })
}

function activeProjects(projects: readonly CaddyProject[], networkVisibility: "public" | "private"): CaddyProject[] {
  return projects
    .filter((project) =>
      projectRoutes(project).some(
        (route) => projectRouteIsActive(route) && projectRouteIsVisible(route, networkVisibility),
      ),
    )
    .sort((left, right) => {
      const leftRoute = projectRoutes(left).find(projectRouteIsActive)
      const rightRoute = projectRoutes(right).find(projectRouteIsActive)
      const domainOrder = (leftRoute === undefined ? left.name : projectRouteDomain(leftRoute)).localeCompare(
        rightRoute === undefined ? right.name : projectRouteDomain(rightRoute),
      )
      if (domainOrder !== 0) return domainOrder

      const ownerOrder = stringCompare(left.owner, right.owner)
      if (ownerOrder !== 0) return ownerOrder
      return stringCompare(left.name, right.name)
    })
}

function oidcNormalized(oidc: OidcOptions): Required<OidcOptions> {
  return {
    providerName: oidc.providerName,
    issuer: oidc.issuer,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    scope: oidc.scope ?? ["openid", "email", "profile"],
    username: oidc.username ?? "email",
    cookieName: oidc.cookieName ?? "caddy",
    cookieSecret: oidc.cookieSecret,
    cookieMaxAge: oidc.cookieMaxAge ?? "168h",
    redirectUrl: oidc.redirectUrl ?? "/oauth2/callback",
  }
}

function oidcHandler(providerName: string): Record<string, unknown> {
  return {
    handler: "oidc",
    provider: providerName,
    policies: [
      {
        action: "allow",
        match: {
          user: {
            usernames: ["*"],
          },
        },
      },
    ],
  }
}

function docsRoutes(docsRoot: string): Record<string, unknown>[] {
  return [
    {
      group: "docs",
      match: [
        {
          path_regexp: {
            name: "project_docs",
            pattern: "^/docs/((?:[A-Za-z0-9][A-Za-z0-9._-]*/)*[A-Za-z0-9][A-Za-z0-9._-]*\\.md)$",
          },
        },
      ],
      handle: [
        {
          handler: "subroute",
          routes: [
            {
              handle: [
                { handler: "vars", root: docsRoot },
                {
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
                },
                { handler: "templates" },
                { handler: "static_response", body: caddyDocsTemplate },
              ],
            },
          ],
        },
      ],
    },
    {
      group: "docs",
      match: [{ path: ["/docs", "/docs/*"] }],
      handle: [
        {
          handler: "subroute",
          routes: [
            {
              handle: [{ handler: "static_response", body: "Not found", status_code: 404 }],
            },
          ],
        },
      ],
    },
  ]
}

// Denies any request whose path has a segment starting with "." (/.git, /.env,
// /dir/.secret). RE2 has no lookahead, so /.well-known/* is excluded with a
// `not` matcher instead. Both matchers sit in one object: Caddy ANDs keys of
// one matcher set, but ORs separate entries of the `match` array. Caddy cleans
// the path before matching, so traversal such as /.well-known/../.git is caught.
// Static rows answer it with `Cache-Control: no-store` like every other static 404.
function dotfileDenyRoute(noStore = false): Record<string, unknown> {
  return {
    match: [{ not: [{ path: ["/.well-known", "/.well-known/*"] }], path_regexp: { pattern: "(^|/)\\." } }],
    handle: [
      noStore
        ? staticNotFoundResponse("Not found")
        : { handler: "static_response", body: "Not found", status_code: 404 },
    ],
  }
}

// Pages sends 404s uncacheable: every 404 of a static row carries `Cache-Control: no-store` and
// never `_headers` values (those run only on routes that serve an existing file).
const staticNotFoundCacheControl = "no-store"

function staticNotFoundResponse(body?: string): Record<string, unknown> {
  return {
    handler: "static_response",
    status_code: 404,
    headers: { "Cache-Control": [staticNotFoundCacheControl] },
    ...(body === undefined ? {} : { body }),
  }
}

// Immediate (not deferred): set on the header map before file_server writes the 404.html body,
// so the require-guarded no-cache default further out leaves it alone.
function staticNotFoundHeaders(): Record<string, unknown> {
  return { handler: "headers", response: { set: { "Cache-Control": [staticNotFoundCacheControl] } } }
}

function proxyHandler(caddy: ProjectCaddy): Record<string, unknown> {
  const proxy: Record<string, unknown> = {
    handler: "reverse_proxy",
    upstreams: [{ dial: `localhost:${caddy.port}` }],
    stream_close_delay: caddyProxyStreamCloseDelay,
  }

  if (caddy.flushInterval !== undefined) proxy.flush_interval = caddy.flushInterval

  const headerEntries = Object.entries(caddy.headerUp)
  if (headerEntries.length > 0) {
    const set = Object.fromEntries(headerEntries.map(([key, value]) => [key, [value]])) as Record<string, string[]>
    proxy.headers = { request: { set } }
  }

  return proxy
}

// Shared transport defaults for every project web route. Brotli is omitted:
// the installed Caddy builds only register http.encoders.gzip and
// http.encoders.zstd, so prefer follows Caddy's own default order minus br.
function webEncodeHandler(): Record<string, unknown> {
  return {
    handler: "encode",
    encodings: { zstd: {}, gzip: {} },
    prefer: ["zstd", "gzip"],
    minimum_length: 512,
  }
}

const webAssetsCachePath = "/assets/*"
const webAssetsCacheControl = "public, max-age=31536000, immutable"

// ResponseMatcher (modules/caddyhttp/responsematchers.go) supports only
// status_code (single digit = whole class, see StatusCodeMatches in
// modules/caddyhttp/caddyhttp.go) and header allowlists with `*` wildcards
// (see matchHeaders in modules/caddyhttp/matchers.go). There is no negation,
// so an HTML fallback cannot be excluded directly; instead the immutable
// header is set only for successful responses whose Content-Type looks like
// a Vite build asset. A missing chunk served as index.html (text/html) or a
// 404 therefore never matches.
const webAssetsCacheContentTypes = [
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

// JSON equivalent of `header /assets/* ?Cache-Control ...`: set only when the
// upstream response left Cache-Control absent. Require (without deferred)
// applies at response write time, after reverse_proxy/file_server ran.
function webAssetsCacheHandler(): Record<string, unknown> {
  return {
    handler: "headers",
    response: {
      require: {
        status_code: [2],
        headers: { "Cache-Control": null, "Content-Type": webAssetsCacheContentTypes },
      },
      set: { "Cache-Control": [webAssetsCacheControl] },
    },
  }
}

// General static route (HTML, SPA fallback, unhashed data files): always
// revalidate. Without Cache-Control browsers apply heuristic freshness (10% of
// the age since Last-Modified) and can keep a stale index.html that points at
// deleted hashed chunks. file_server sends ETag/Last-Modified, so revalidation
// is a cheap 304. Set only when absent, like the /assets/* handler above.
const webStaticCacheControl = "no-cache"

function webStaticRevalidateHandler(): Record<string, unknown> {
  return {
    handler: "headers",
    response: {
      require: { headers: { "Cache-Control": null } },
      set: { "Cache-Control": [webStaticCacheControl] },
    },
  }
}

function proxyRouteHandles(caddy: ProjectCaddy): Record<string, unknown>[] {
  return [webEncodeHandler(), proxyHandler(caddy)]
}

function proxyAssetsRoute(caddy: ProjectCaddy): Record<string, unknown> {
  return {
    match: [{ path: [webAssetsCachePath] }],
    handle: [webEncodeHandler(), webAssetsCacheHandler(), proxyHandler(caddy)],
  }
}

function staticFileServer(caddy: ProjectCaddy): Record<string, unknown> {
  const fileServer: Record<string, unknown> = { handler: "file_server" }
  if (caddy.browse) fileServer.browse = caddy.browseTemplate ? { template_file: caddy.browseTemplate } : {}
  return fileServer
}

// 308 to `location`, keeping the request query (Pages behaviour for its HTML redirects).
function staticPermanentRedirect(location: string): Record<string, unknown> {
  return {
    handler: "subroute",
    routes: [
      {
        match: [{ vars_regexp: { "{http.request.uri.query}": { pattern: "." } } }],
        handle: [
          {
            handler: "static_response",
            status_code: 308,
            headers: { Location: [`${location}?{http.request.uri.query}`] },
          },
        ],
      },
      { handle: [{ handler: "static_response", status_code: 308, headers: { Location: [location] } }] },
    ],
  }
}

// Pages trailing-slash handling for HTML (developers.cloudflare.com/pages/configuration/serving-pages):
// - `/foo/` with `foo.html` but no `foo/index.html` → 308 `/foo`;
// - `/foo` with `foo/index.html` but neither a `foo` file nor `foo.html` → 308 `/foo/`.
// The capture excludes empty segments, so a `//host/` path can never become a protocol-relative Location.
function staticTrailingSlashRoutes(caddy: ProjectCaddy): Record<string, unknown>[] {
  const path = "{http.request.uri.path}"
  const withoutSlash = "{http.regexp.pages_slash.1}"
  return [
    {
      match: [{ path_regexp: { name: "pages_slash", pattern: "^(/[^/]+(?:/[^/]+)*)/$" } }],
      handle: [
        {
          handler: "subroute",
          routes: [
            {
              match: [
                {
                  file: { root: caddy.path, try_files: [`${withoutSlash}.html`] },
                  not: [{ file: { root: caddy.path, try_files: [`${path}index.html`] } }],
                },
              ],
              handle: [staticPermanentRedirect(withoutSlash)],
            },
          ],
        },
      ],
    },
    {
      match: [
        {
          not: [{ path_regexp: { pattern: "/$" } }, { file: { root: caddy.path, try_files: [path, `${path}.html`] } }],
          file: { root: caddy.path, try_files: [`${path}/index.html`] },
        },
      ],
      handle: [staticPermanentRedirect(`${path}/`)],
    },
  ]
}

// Pages `.html` canonicalization (only when the requested file exists, query kept):
// - `/index.html` → `/`, `/foo/index.html` → `/foo/`;
// - `/foo.html` → `/foo`.
// The targets are served by the clean-URL lookup (`foo.html`, `foo/index.html`) and the
// trailing-slash rules never redirect them back, because the file is known to exist.
// Skipped after a `_redirects` 200 rewrite: its internal target (often `/index.html`) is served.
// The captures exclude empty segments, so `//host/index.html` can never yield a protocol-relative Location.
const staticHtmlIndexPattern = "^((?:/[^/]+)*)/index\\.html$"
const staticHtmlFilePattern = "^(/(?:[^/]+/)*[^/]+)\\.html$"

function staticHtmlCanonicalRoutes(caddy: ProjectCaddy): Record<string, unknown>[] {
  const path = "{http.request.uri.path}"
  const notRewritten = { vars: { [caddyPagesRewrittenVar]: ["1"] } }
  const exists = { file: { root: caddy.path, try_files: [path] } }
  return [
    {
      match: [
        { not: [notRewritten], path_regexp: { name: "pages_index", pattern: staticHtmlIndexPattern }, ...exists },
      ],
      handle: [staticPermanentRedirect("{http.regexp.pages_index.1}/")],
    },
    {
      match: [
        {
          not: [notRewritten, { path_regexp: { pattern: "/index\\.html$" } }],
          path_regexp: { name: "pages_html", pattern: staticHtmlFilePattern },
          ...exists,
        },
      ],
      handle: [staticPermanentRedirect("{http.regexp.pages_html.1}")],
    },
  ]
}

// SPA fallback skips requests that look like static assets (a missing chunk, image or data
// file must stay a 404); any other path, also one with a dot such as `/views/Report v1.2`,
// gets index.html like Pages' SPA mode.
const staticSpaAssetPattern =
  "(?i)\\.(?:js|mjs|cjs|css|map|json|txt|xml|webmanifest|wasm|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|pdf)$"

function staticRoute(
  caddy: ProjectCaddy,
  assets = false,
  pagesHeaders?: Record<string, unknown>,
): Record<string, unknown> {
  // `_headers` apply only where an existing file is served (not the 404 page).
  const headers = pagesHeaders === undefined ? [] : [pagesHeaders]
  const path = "{http.request.uri.path}"
  const routes: Record<string, unknown>[] = [
    ...staticHtmlCanonicalRoutes(caddy),
    ...(assets ? [] : staticTrailingSlashRoutes(caddy)),
    {
      match: [
        { file: { root: caddy.path, try_files: assets ? [path] : [path, `${path}.html`, `${path}/index.html`] } },
      ],
      handle: [{ handler: "rewrite", uri: "{http.matchers.file.relative}" }, ...headers, staticFileServer(caddy)],
    },
  ]
  if (caddy.spa === true && !assets) {
    routes.push({
      match: [
        {
          not: [{ path_regexp: { pattern: staticSpaAssetPattern } }],
          file: { root: caddy.path, try_files: ["/index.html"] },
        },
      ],
      handle: [{ handler: "rewrite", uri: "/index.html" }, ...headers, staticFileServer(caddy)],
    })
  }
  routes.push({
    match: [{ file: { root: caddy.path, try_files: ["/404.html"] } }],
    handle: [
      { handler: "rewrite", uri: "/404.html" },
      staticNotFoundHeaders(),
      { handler: "file_server", status_code: 404 },
    ],
  })
  // No 404.html: a plain 404 with no-store. A file_server error 404 would bypass response headers,
  // so only directory listings (browse) still reach file_server.
  if (caddy.browse) {
    routes.push({
      match: [{ file: { root: caddy.path, try_files: [`${path}/`] } }],
      handle: [staticFileServer(caddy)],
    })
  }
  routes.push({ handle: [staticNotFoundResponse()] })
  return {
    ...(assets ? { match: [{ path: [webAssetsCachePath] }] } : {}),
    handle: [
      webEncodeHandler(),
      webStaticRevalidateHandler(),
      ...(assets ? [webAssetsCacheHandler()] : []),
      { handler: "vars", root: caddy.path },
      { handler: "subroute", routes },
    ],
  }
}

function staticAssetsRoute(caddy: ProjectCaddy, pagesHeaders?: Record<string, unknown>): Record<string, unknown> {
  return staticRoute(caddy, true, pagesHeaders)
}

function staticHealthRoute(): Record<string, unknown> {
  return {
    match: [{ path: ["/__preview/health"] }],
    handle: [
      {
        handler: "static_response",
        status_code: 200,
        headers: { "Content-Type": ["application/json"] },
        body: '{"status":"ok"}',
      },
    ],
  }
}

// Permanent redirect that keeps the request path and query: {http.request.uri} is the full original URI.
function redirectRoute(caddy: ProjectCaddy): Record<string, unknown> {
  const target = (caddy.redirectTo ?? "").replace(/\/+$/, "")
  return {
    match: [{ host: [...caddy.domains] }],
    terminal: true,
    handle: [
      {
        handler: "static_response",
        status_code: 308,
        headers: { Location: [`${target}{http.request.uri}`] },
      },
    ],
  }
}

// Static serving after the deny routes: health, the root's `_redirects` and
// `_headers` (when the daemon read them), then assets and the general route.
function staticServeRoutes(caddy: ProjectCaddy, pagesRules: CaddyPagesRulesByRoot): Record<string, unknown>[] {
  const pages = caddyPagesRoutes(pagesRules.get(caddy.path))
  return [
    staticHealthRoute(),
    ...pages.redirects,
    staticAssetsRoute(caddy, pages.headers),
    staticRoute(caddy, false, pages.headers),
  ]
}

function projectRoute(
  route: CaddyProjectRoute,
  options: CaddyConfigOptions,
  pagesRules: CaddyPagesRulesByRoot,
): Record<string, unknown> {
  const caddy = route.caddy
  if (caddy.kind === "redirect") return redirectRoute(caddy)
  const inner: Record<string, unknown>[] = []
  const routedValue = caddy.routed ?? (caddy.kind === "static" ? "static" : String(caddy.port))
  inner.push({
    handle: [
      {
        handler: "headers",
        response: {
          set: {
            Routed: [routedValue],
          },
        },
      },
    ],
  })

  const pathOidc = caddy.oidcPaths !== undefined && caddy.oidcPaths.length > 0 && options.oidc !== undefined
  const fullOidc = !pathOidc && caddy.access === "internal" && options.oidc !== undefined

  if (fullOidc && options.oidc !== undefined) {
    inner.push({ handle: [oidcHandler(options.oidc.providerName)] })
  }

  const docsRoot =
    caddy.docs === true
      ? caddy.docsPath && caddy.docsPath !== ""
        ? caddy.docsPath
        : caddy.path !== ""
          ? `${caddy.path}/docs`
          : ""
      : ""
  if (caddy.kind === "static") {
    inner.push({
      match: [{ path: ["/_headers", "/_redirects", "/_routes.json", "/_worker.js"] }],
      handle: [staticNotFoundResponse("Not found")],
    })
  }
  if (docsRoot !== "") inner.push(...docsRoutes(docsRoot))

  if (caddy.kind === "static" || caddy.denyDotfiles === true) inner.push(dotfileDenyRoute(caddy.kind === "static"))

  if (caddy.staticAllow && caddy.staticAllow.length > 0 && caddy.kind === "static") {
    inner.push({
      match: [{ not: caddy.staticAllow.map((path) => ({ path: [path] })) }],
      handle: [
        {
          handler: "static_response",
          body: "Only markdown and YAML files are accessible",
          status_code: 403,
        },
      ],
    })
  }

  if (pathOidc && options.oidc !== undefined) {
    const oidcPaths = caddy.oidcPaths ?? []
    if (caddy.kind === "proxy") {
      inner.push({
        match: [{ path: [...oidcPaths] }],
        handle: [
          {
            handler: "subroute",
            routes: [{ handle: [oidcHandler(options.oidc.providerName), ...proxyRouteHandles(caddy)] }],
          },
        ],
      })
      inner.push(proxyAssetsRoute(caddy))
      inner.push({ handle: proxyRouteHandles(caddy) })
    } else {
      inner.push({
        match: [{ path: [...oidcPaths] }],
        handle: [
          {
            handler: "subroute",
            routes: [{ handle: [oidcHandler(options.oidc.providerName)] }, ...staticServeRoutes(caddy, pagesRules)],
          },
        ],
      })
      inner.push(...staticServeRoutes(caddy, pagesRules))
    }
  } else if (caddy.kind === "static") {
    inner.push(...staticServeRoutes(caddy, pagesRules))
  } else {
    inner.push(proxyAssetsRoute(caddy))
    inner.push({ handle: proxyRouteHandles(caddy) })
  }

  return {
    match: [{ host: [...caddy.domains] }],
    terminal: true,
    handle: [
      {
        handler: "subroute",
        routes: inner,
      },
    ],
  }
}

function projectAccessLogEncoder(): Record<string, unknown> {
  return { format: "json" }
}

function projectAccessLogConfig(
  projects: readonly CaddyProject[],
  root: string,
  networkVisibility: "public" | "private",
): Result<{
  logging: { logs: Record<string, unknown> }
  serverLogs: { logger_names: Record<string, string[]>; should_log_credentials: true }
}> {
  const op = "caddyConfigGenerate"
  const logs: Record<string, unknown> = {}
  const loggerNames: Record<string, string[]> = {}
  const exclusions: string[] = []

  for (const project of projects) {
    const routes = projectRoutes(project).filter(
      (route) => projectRouteIsActive(route) && projectRouteIsVisible(route, networkVisibility),
    )
    if (routes.length === 0) continue

    const id = projectAccessLogId(project)
    const pathR = projectAccessLogPath(root, project)
    if (!pathR.success) return createResultError(op, pathR.errorMessage)

    const accessLogger = `http.log.access.${id}`
    logs[id] = {
      writer: {
        output: "file",
        filename: pathR.data,
        mode: "0600",
        dir_mode: "0700",
        roll_size_mb: projectAccessLogCaddyRetention.rollSizeMb,
        roll_at: ["00:00"],
        roll_gzip: true,
        roll_keep_days: projectAccessLogCaddyRetention.rollKeepDays,
        roll_keep: projectAccessLogCaddyRetention.rollKeep,
      },
      encoder: projectAccessLogEncoder(),
      include: [accessLogger],
    }
    exclusions.push(accessLogger)
    for (const route of routes) {
      for (const domain of route.caddy.domains) loggerNames[domain] = [id]
    }
  }

  return createResult({
    logging: { logs: { default: { exclude: exclusions }, ...logs } },
    serverLogs: { logger_names: loggerNames, should_log_credentials: true },
  })
}

function projectDomainsValidate(routes: readonly CaddyProjectRoute[]): Result<void> {
  const op = "caddyConfigGenerate"
  const domains = new Set<string>()

  for (const route of routes) {
    const caddy = route.caddy
    if (caddy.kind === "static" && caddy.path === "") {
      return createResultError(op, `static project requires path: ${route.project.name}`)
    }
    if (caddy.kind === "redirect" && caddy.redirectTo === undefined) {
      return createResultError(op, `redirect project requires redirectTo: ${route.project.name}`)
    }

    for (const domain of caddy.domains) {
      if (domains.has(domain)) return createResultError(op, `duplicate domain: ${domain}`)
      domains.add(domain)
    }
  }

  return createResult(undefined)
}

/**
 * `pagesRules`: parsed `_redirects`/`_headers` per static root path (see
 * caddyPagesRulesReaderCreate). Omitted by callers that only validate rows.
 */
export function caddyConfigGenerate(
  projects: unknown,
  options: unknown = {},
  pagesRules: CaddyPagesRulesByRoot = new Map(),
): Result<CaddyConfig> {
  const op = "caddyConfigGenerate"
  try {
    const projectsParsed = projectsParse(projects)
    if (!projectsParsed.success) return projectsParsed

    const optionsParsed = a.safeParse(caddyConfigOptionsSchema, options)
    if (!optionsParsed.success) return createResultError(op, `invalid options: ${a.summarize(optionsParsed.issues)}`)

    const active = activeProjectRoutes(projectsParsed.data, optionsParsed.output.networkVisibility)
    const domainsResult = projectDomainsValidate(active)
    if (!domainsResult.success) return domainsResult

    const config: CaddyConfig = {
      apps: {
        http: {
          servers: {
            srv0: {
              listen: optionsParsed.output.httpsListeners ?? [optionsParsed.output.httpsListener],
              routes: active.map((route) => projectRoute(route, optionsParsed.output, pagesRules)),
            },
          },
        },
      },
    }

    if (optionsParsed.output.caddyAccessLogRoot !== undefined && active.length > 0) {
      const accessLogR = projectAccessLogConfig(
        activeProjects(projectsParsed.data, optionsParsed.output.networkVisibility),
        optionsParsed.output.caddyAccessLogRoot,
        optionsParsed.output.networkVisibility,
      )
      if (!accessLogR.success) return accessLogR
      config.apps.http.servers.srv0.logs = accessLogR.data.serverLogs
      config.logging = accessLogR.data.logging
    }

    if (optionsParsed.output.oidc !== undefined) {
      const oidc = oidcNormalized(optionsParsed.output.oidc)
      const provider = {
        issuer: oidc.issuer,
        client_id: oidc.clientId,
        client_secret: oidc.clientSecret,
        scope: oidc.scope,
        username: oidc.username,
        authenticators: {
          authenticators: [
            {
              authenticator: "cookie",
              name: oidc.cookieName,
              secret: oidc.cookieSecret,
              max_age: oidc.cookieMaxAge,
              redirect_url: oidc.redirectUrl,
            },
          ],
        },
      }
      config.apps.oidc = { providers: Object.fromEntries([[oidc.providerName, provider]]) }
    }

    return createResult(config)
  } catch {
    return createResultError(op, "invalid Caddy generation input")
  }
}
