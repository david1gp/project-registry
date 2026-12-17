# Unified Caddy caching & compression defaults

## Goal

Every web project gets the same transport defaults from Caddy, so apps stop re-implementing them:

- **Compression** (zstd, br, gzip) done by Caddy for all responses. Caddy's `encode` skips responses that already carry `Content-Encoding`, so app-compressed responses are untouched (verify in Caddy source before relying on it).
- **`/assets/*`** (Vite content-hashed output) → `Cache-Control: public, max-age=31536000, immutable`, set **only if the upstream did not set Cache-Control** (Caddyfile `header ?Cache-Control ...`; JSON: headers handler with `response.require` / deferred set-if-absent).
- **Static projects, everything else** (`/`, SPA fallback, unhashed data files; `kind: static` general route only) → `Cache-Control: no-cache`, set only if absent (`response.require` `Cache-Control: null`). Without it browsers apply heuristic freshness and can serve a stale `index.html` referencing deleted hashed chunks. file_server ETag makes revalidation a 304. Proxy and redirect projects are untouched.
- **HTML and everything else**: left to each app (multisub no-store admin, SEO pages revalidate, etc.).

## Decisions (user-confirmed)

1. Preview first (project-registry generator), then production (`~/cs`, i.e. `/home/david/cs`).
2. Static `/assets/*` compression belongs to Caddy. Apps may keep compressing API/HTML responses; remove app-side compression that only exists for static assets once Caddy encodes in both preview and production.
3. `public/images`, `public/videos`, `public/fonts` must not exist in projects: their files go to assets-service (see `assets` skill, `/home/david/.pi/agent/skills/assets/SKILL.md`), references updated, folders deleted, and the `/images/*`, `/videos/*`, `/fonts/*` rules removed from `public/_headers`.

## Context

- Preview Caddy config is generated as Caddy JSON by `/adaptive/project-registry/src/caddy/caddyConfigGenerate.ts` (project proxy handler ~L178–193, `caddyConfigGenerate` ~L424). Live Caddy: systemd `caddy`, `/home/caddy/.config/caddy/autosave.json`, admin API `127.0.0.1:2019`.
- Projects in scope: `/projects/multisub`, `/projects/coding-configurator`, `/projects/semesterkur`, `/projects/eventoren` (all Vite, `assetsDir: "assets"`).
- App-side compression today: multisub `src/server/responseCompressionApply.ts`, `staticRequestHandle.ts` (br/gzip static variants + API); coding-configurator `src/server/serverCreate.ts` (Hono `compress()` global), `serverStaticResponse.ts` (immutable assets).
- Production: only multisub goes through `~/cs` root Caddy (`/home/david/cs/caddy/config/Caddyfile`, multisub block ~L86–121, already `encode zstd gzip` + `flush_interval -1`). semesterkur and eventoren production are Cloudflare Pages (`public/_headers` apply, CF compresses). coding-configurator production is `coding-configurator.wonder1.de` via project-registry (covered by task 1).
- Preview baseline (`/`): multisub no-store/no encoding on HTML; coding-configurator no-cache/no encoding; semesterkur and eventoren already `br`.

## Task 4 decision

multisub keeps its cached precompressed static variants (br, better than on-the-fly zstd/gzip since Caddy has no br) and its HEAD content-length handling; it drops compression of API/dynamic responses (Caddy encodes them in preview and production). coding-configurator drops Hono `compress()` entirely.

## Tasks

1. **Preview generator** (project-registry): add encode + conditional `/assets/*` Cache-Control to every project proxy route; unit tests; apply to live Caddy; verify headers on the 4 previews (`/` and one `/assets/*.js`, HEAD and GET, `Accept-Encoding: br, gzip` → exactly one `content-encoding`). Status: done (project-registry 6e12bd8, live; installed Caddy has no `br` encoder → zstd, gzip; app-precompressed br passes through)
2. **Production** (`~/cs`): shared `(webapp_defaults)` snippet imported by the multisub block only (not mail/stalwart/openshorts/voices/backends), validate, reload, verify. Status: done (`~/cs` 1f973a8; stock Caddy has no `br` encoder → `encode zstd gzip`; app-precompressed br passes through)
3. **Assets cleanup** per project (4 projects, parallel): move `public/images|videos|fonts` content to assets-service, update references, delete folders, remove those `_headers` rules (folders are already empty in all 4). Status: done (multisub ffe46150, coding-configurator 6377f05, semesterkur 0c728315 incl. `src/server/http/httpHeaderRules.ts`; eventoren had none). Not deployed yet.
4. **App compression trim** (multisub, coding-configurator): drop static-asset-only compression now provided by Caddy, keep API/HTML behaviour. multisub done (d87163a4, preview deployed, prod not deployed); coding-configurator done (9c7498f, deployed = prod).  Status: done. Also trim `/images|/videos|/fonts` from multisub `staticImmutablePrefixes` (`src/server/staticRequestHandle.ts:9`). Status: todo (after 1)
5. Review + final header check on preview and production. Status: done (review `docs/20261205_review_unified_caddy_caching.md`; P1 fixed in 4bbb3f8: `/assets/*` immutable only on 2xx with asset Content-Type, static sites 404 missing assets instead of SPA fallback; P2 SSE gzip and P3 304 ETag suffix accepted as stock Caddy behaviour)
