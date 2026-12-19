// Expected Caddy JSON for `kind: static` services (Pages parity): clean URLs,
// 404.html with status 404, opt-in SPA fallback, health endpoint and caching.

type StaticRouteOptions = { browse?: Record<string, unknown>; spa?: boolean; pagesHeaders?: Record<string, unknown> }

const uriPath = "{http.request.uri.path}"

const encodeHandler = {
  handler: "encode",
  encodings: { zstd: {}, gzip: {} },
  prefer: ["zstd", "gzip"],
  minimum_length: 512,
}

const revalidateHandler = {
  handler: "headers",
  response: {
    require: { headers: { "Cache-Control": null } },
    set: { "Cache-Control": ["no-cache"] },
  },
}

const assetsCacheHandler = {
  handler: "headers",
  response: {
    require: {
      status_code: [2],
      headers: {
        "Cache-Control": null,
        "Content-Type": [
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
        ],
      },
    },
    set: { "Cache-Control": ["public, max-age=31536000, immutable"] },
  },
}

function fileServer(options: StaticRouteOptions): Record<string, unknown> {
  return options.browse === undefined ? { handler: "file_server" } : { handler: "file_server", browse: options.browse }
}

// Every static 404 is uncacheable (Pages parity) and never carries `_headers` values.
function notFound(body?: string): Record<string, unknown> {
  return {
    handler: "static_response",
    status_code: 404,
    headers: { "Cache-Control": ["no-store"] },
    ...(body === undefined ? {} : { body }),
  }
}

const notFoundHeaders = { handler: "headers", response: { set: { "Cache-Control": ["no-store"] } } }

function permanentRedirect(location: string): Record<string, unknown> {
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

// Pages trailing-slash redirects: `/foo/` → `/foo` (foo.html only), `/foo` → `/foo/` (foo/index.html only).
function trailingSlashRoutes(root: string): Record<string, unknown>[] {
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
                  file: { root, try_files: [`${withoutSlash}.html`] },
                  not: [{ file: { root, try_files: [`${uriPath}index.html`] } }],
                },
              ],
              handle: [permanentRedirect(withoutSlash)],
            },
          ],
        },
      ],
    },
    {
      match: [
        {
          not: [{ path_regexp: { pattern: "/$" } }, { file: { root, try_files: [uriPath, `${uriPath}.html`] } }],
          file: { root, try_files: [`${uriPath}/index.html`] },
        },
      ],
      handle: [permanentRedirect(`${uriPath}/`)],
    },
  ]
}

// Pages `.html` canonicalization: `/index.html` → `/`, `/foo/index.html` → `/foo/`, `/foo.html` → `/foo`,
// only for existing files and never after a `_redirects` 200 rewrite.
function htmlCanonicalRoutes(root: string): Record<string, unknown>[] {
  const notRewritten = { vars: { pages_rewritten: ["1"] } }
  return [
    {
      match: [
        {
          not: [notRewritten],
          path_regexp: { name: "pages_index", pattern: "^((?:/[^/]+)*)/index\\.html$" },
          file: { root, try_files: [uriPath] },
        },
      ],
      handle: [permanentRedirect("{http.regexp.pages_index.1}/")],
    },
    {
      match: [
        {
          not: [notRewritten, { path_regexp: { pattern: "/index\\.html$" } }],
          path_regexp: { name: "pages_html", pattern: "^(/(?:[^/]+/)*[^/]+)\\.html$" },
          file: { root, try_files: [uriPath] },
        },
      ],
      handle: [permanentRedirect("{http.regexp.pages_html.1}")],
    },
  ]
}

const spaAssetPattern =
  "(?i)\\.(?:js|mjs|cjs|css|map|json|txt|xml|webmanifest|wasm|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|woff2?|ttf|otf|eot|mp4|webm|mp3|wav|ogg|pdf)$"

function fileRoutes(root: string, assets: boolean, options: StaticRouteOptions): Record<string, unknown>[] {
  const routes: Record<string, unknown>[] = [
    ...htmlCanonicalRoutes(root),
    ...(assets ? [] : trailingSlashRoutes(root)),
    {
      match: [
        { file: { root, try_files: assets ? [uriPath] : [uriPath, `${uriPath}.html`, `${uriPath}/index.html`] } },
      ],
      handle: [
        { handler: "rewrite", uri: "{http.matchers.file.relative}" },
        ...(options.pagesHeaders === undefined ? [] : [options.pagesHeaders]),
        fileServer(options),
      ],
    },
  ]
  if (options.spa === true && !assets) {
    routes.push({
      match: [{ not: [{ path_regexp: { pattern: spaAssetPattern } }], file: { root, try_files: ["/index.html"] } }],
      handle: [
        { handler: "rewrite", uri: "/index.html" },
        ...(options.pagesHeaders === undefined ? [] : [options.pagesHeaders]),
        fileServer(options),
      ],
    })
  }
  routes.push({
    match: [{ file: { root, try_files: ["/404.html"] } }],
    handle: [{ handler: "rewrite", uri: "/404.html" }, notFoundHeaders, { handler: "file_server", status_code: 404 }],
  })
  if (options.browse !== undefined) {
    routes.push({ match: [{ file: { root, try_files: [`${uriPath}/`] } }], handle: [fileServer(options)] })
  }
  routes.push({ handle: [notFound()] })
  return routes
}

export const caddyStaticRouteFixtures = {
  notFound,
  controlFileDenial: {
    match: [{ path: ["/_headers", "/_redirects", "/_routes.json", "/_worker.js"] }],
    handle: [notFound("Not found")],
  },
  dotfileDenial: {
    match: [{ not: [{ path: ["/.well-known", "/.well-known/*"] }], path_regexp: { pattern: "(^|/)\\." } }],
    handle: [notFound("Not found")],
  },
  encodeHandler,
  revalidateHandler,
  assetsCacheHandler,
  health: {
    match: [{ path: ["/__preview/health"] }],
    handle: [
      {
        handler: "static_response",
        status_code: 200,
        headers: { "Content-Type": ["application/json"] },
        body: '{"status":"ok"}',
      },
    ],
  },
  general(root: string, options: StaticRouteOptions = {}): Record<string, unknown> {
    return {
      handle: [
        encodeHandler,
        revalidateHandler,
        { handler: "vars", root },
        { handler: "subroute", routes: fileRoutes(root, false, options) },
      ],
    }
  },
  assets(root: string, options: StaticRouteOptions = {}): Record<string, unknown> {
    return {
      match: [{ path: ["/assets/*"] }],
      handle: [
        encodeHandler,
        revalidateHandler,
        assetsCacheHandler,
        { handler: "vars", root },
        { handler: "subroute", routes: fileRoutes(root, true, options) },
      ],
    }
  },
}
