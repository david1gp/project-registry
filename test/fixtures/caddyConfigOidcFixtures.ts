import type { Project } from "../../src/project/Project.js"
import { caddyConfigGenerateFixtures } from "./caddyConfigGenerateFixtures.js"

const oidcHandler = {
  handler: "oidc",
  provider: "zitadel",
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

const staticRevalidateHandler = {
  handler: "headers",
  response: {
    require: { headers: { "Cache-Control": null } },
    set: { "Cache-Control": ["no-cache"] },
  },
}

const encodeHandler = {
  handler: "encode",
  encodings: { zstd: {}, gzip: {} },
  prefer: ["zstd", "gzip"],
  minimum_length: 512,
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

const assetsCacheMatch = [{ path: ["/assets/*"] }]

const internalProxyRoute = {
  match: [{ host: ["hermes.example"] }],
  terminal: true,
  handle: [
    {
      handler: "subroute",
      routes: [
        {
          handle: [{ handler: "headers", response: { set: { Routed: ["9119"] } } }],
        },
        { handle: [oidcHandler] },
        {
          match: assetsCacheMatch,
          handle: [
            encodeHandler,
            assetsCacheHandler,
            {
              handler: "reverse_proxy",
              upstreams: [{ dial: "localhost:9119" }],
              stream_close_delay: "10m",
              headers: {
                request: {
                  set: {
                    Host: ["127.0.0.1:9119"],
                    Origin: ["http://127.0.0.1:9119"],
                  },
                },
              },
              flush_interval: -1,
            },
          ],
        },
        {
          handle: [
            encodeHandler,
            {
              handler: "reverse_proxy",
              upstreams: [{ dial: "localhost:9119" }],
              stream_close_delay: "10m",
              headers: {
                request: {
                  set: {
                    Host: ["127.0.0.1:9119"],
                    Origin: ["http://127.0.0.1:9119"],
                  },
                },
              },
              flush_interval: -1,
            },
          ],
        },
      ],
    },
  ],
}

const dotfileDenyRoute = {
  match: [{ not: [{ path: ["/.well-known", "/.well-known/*"] }], path_regexp: { pattern: "(^|/)\\." } }],
  handle: [{ handler: "static_response", body: "Not found", status_code: 404 }],
}

const internalStaticRoute = {
  match: [{ host: ["demos.example"] }],
  terminal: true,
  handle: [
    {
      handler: "subroute",
      routes: [
        {
          handle: [{ handler: "headers", response: { set: { Routed: ["static"] } } }],
        },
        { handle: [oidcHandler] },
        dotfileDenyRoute,
        {
          match: assetsCacheMatch,
          handle: [
            encodeHandler,
            assetsCacheHandler,
            { handler: "vars", root: "/home/leo/projects/demos" },
            { handler: "file_server", browse: {} },
          ],
        },
        {
          handle: [
            encodeHandler,
            staticRevalidateHandler,
            { handler: "vars", root: "/home/leo/projects/demos" },
            { handler: "file_server", browse: {} },
          ],
        },
      ],
    },
  ],
}

const pathProxyRoute = {
  match: [{ host: ["path-proxy.example"] }],
  terminal: true,
  handle: [
    {
      handler: "subroute",
      routes: [
        {
          handle: [{ handler: "headers", response: { set: { Routed: ["9119"] } } }],
        },
        {
          match: [{ path: ["/private/*", "/admin"] }],
          handle: [
            {
              handler: "subroute",
              routes: [
                {
                  handle: [
                    oidcHandler,
                    encodeHandler,
                    { handler: "reverse_proxy", upstreams: [{ dial: "localhost:9119" }], stream_close_delay: "10m" },
                  ],
                },
              ],
            },
          ],
        },
        {
          match: assetsCacheMatch,
          handle: [
            encodeHandler,
            assetsCacheHandler,
            { handler: "reverse_proxy", upstreams: [{ dial: "localhost:9119" }], stream_close_delay: "10m" },
          ],
        },
        {
          handle: [
            encodeHandler,
            { handler: "reverse_proxy", upstreams: [{ dial: "localhost:9119" }], stream_close_delay: "10m" },
          ],
        },
      ],
    },
  ],
}

const pathStaticRoute = {
  match: [{ host: ["path-static.example"] }],
  terminal: true,
  handle: [
    {
      handler: "subroute",
      routes: [
        {
          handle: [{ handler: "headers", response: { set: { Routed: ["static"] } } }],
        },
        dotfileDenyRoute,
        {
          match: [{ path: ["/private/*", "/admin"] }],
          handle: [
            {
              handler: "subroute",
              routes: [
                {
                  handle: [
                    oidcHandler,
                    encodeHandler,
                    staticRevalidateHandler,
                    { handler: "vars", root: "/home/leo/projects/demos" },
                    { handler: "file_server", browse: {} },
                  ],
                },
              ],
            },
          ],
        },
        {
          match: assetsCacheMatch,
          handle: [
            encodeHandler,
            assetsCacheHandler,
            { handler: "vars", root: "/home/leo/projects/demos" },
            { handler: "file_server", browse: {} },
          ],
        },
        {
          handle: [
            encodeHandler,
            staticRevalidateHandler,
            { handler: "vars", root: "/home/leo/projects/demos" },
            { handler: "file_server", browse: {} },
          ],
        },
      ],
    },
  ],
}

export const caddyConfigOidcFixtures = {
  options: caddyConfigGenerateFixtures.oidcOptions,
  projects: {
    internalProxy: caddyConfigGenerateFixtures.internalProxy,
    internalStatic: caddyConfigGenerateFixtures.internalStatic,
    pathProxy: caddyConfigGenerateFixtures.pathProxy,
    pathStatic: caddyConfigGenerateFixtures.pathStatic,
  } satisfies Record<string, Project>,
  legacyRoutes: {
    internalProxy: internalProxyRoute,
    internalStatic: internalStaticRoute,
    pathProxy: pathProxyRoute,
    pathStatic: pathStaticRoute,
  },
} as const
