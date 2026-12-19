// Expected Caddy JSON for `kind: static` services (Pages parity): clean URLs,
// 404.html with status 404, opt-in SPA fallback, health endpoint and caching.

type StaticRouteOptions = { browse?: Record<string, unknown>; spa?: boolean }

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

function fileRoutes(root: string, assets: boolean, options: StaticRouteOptions): Record<string, unknown>[] {
  const routes: Record<string, unknown>[] = [
    {
      match: [
        { file: { root, try_files: assets ? [uriPath] : [uriPath, `${uriPath}.html`, `${uriPath}/index.html`] } },
      ],
      handle: [{ handler: "rewrite", uri: "{http.matchers.file.relative}" }, fileServer(options)],
    },
  ]
  if (options.spa === true && !assets) {
    routes.push({
      match: [{ not: [{ path_regexp: { pattern: "\\.[^/]+$" } }], file: { root, try_files: ["/index.html"] } }],
      handle: [{ handler: "rewrite", uri: "/index.html" }, fileServer(options)],
    })
  }
  routes.push({
    match: [{ file: { root, try_files: ["/404.html"] } }],
    handle: [
      { handler: "rewrite", uri: "/404.html" },
      { handler: "file_server", status_code: 404 },
    ],
  })
  routes.push({ handle: [fileServer(options)] })
  return routes
}

export const caddyStaticRouteFixtures = {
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
