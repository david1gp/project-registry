# Review: unified Caddy caching and compression

## Findings

### P1 — Missing assets on a live static SPA cache the HTML shell for a year

`/adaptive/project-registry/src/caddy/caddyConfigGenerate.ts:264–270,285–296` uses the ordinary SPA matcher (`try_files: [requested path, /index.html]`) inside the new immutable asset route. A missing chunk therefore matches `/index.html` and is served as a successful `text/html` response with immutable caching. Confirmed live: `GET https://sales.contentoren.de/assets/caddy-review-nonexistent-98cf37b.js` returned `200`, `Content-Type: text/html; charset=utf-8`, and `Cache-Control: public, max-age=31536000, immutable`. Its decoded body had the same SHA-256 as `/`. This matters when an older open tab loads a lazy chunk after a deploy, or when a transient deployment miss is later repaired: the browser can reuse the HTML response at the chunk URL instead of retrying. The SPA fallback itself predates the change; the year-long cache for it does not.

**Fix:** Put an existing-requested-file-only matcher on the static asset route. Prefer an uncached 404 for missing assets rather than routing them into the SPA fallback. On proxy routes and the production snippet, require an eligible successful asset response in addition to an absent Cache-Control so the path alone cannot make errors or HTML fallbacks immutable. Add a response-level regression test; the current shape test at `caddyConfigGenerate.test.ts:925–944` explicitly expects the fall-through to `/index.html`.

### P2 — Caddy compresses SSE even though it flushes events

`/adaptive/project-registry/src/caddy/caddyConfigGenerate.ts:211–218,236–243` enables the stock response matcher, which includes `text/*`. `/projects/coding-configurator/src/api/apiRoutesGitRegister.ts:52–79` serves `/api/events` without an explicit compression opt-out, and `9c7498f` removed Hono compression, which excluded SSE. With installed Caddy v2.11.9 and the generated `encode → reverse_proxy` handler configuration in an isolated loopback test, an identity upstream `text/event-stream; charset=utf-8` became `Content-Encoding: gzip` even for small events. Both events were delivered before EOF, about 0.8 s apart as sent: this demonstrates a compression regression against the perf rule, **not** broken streaming. Public `/api/events` returned `401` without credentials, so authenticated live delivery was not tested. Multisub preview's equivalent Caddy chain also has no generic SSE exclusion; production multisub already had the same stock encode policy before the snippet change.

**Fix:** Give Caddy an explicit SSE exclusion or set `Cache-Control: no-cache, no-transform` on SSE responses. Assert identity encoding and delivery before EOF at the handler boundary rather than relying on an app-only test or `flush_interval` alone.

### P2 — Coding-configurator's compressed 304 returns a different strong ETag

`/projects/coding-configurator/src/server/serverStaticResponse.ts:52–61` returns the origin strong tag on both 200 and 304. With edge encoding in `/adaptive/project-registry/src/caddy/caddyConfigGenerate.ts:211–218`, Caddy appends `-gzip` to the encoded 200 and strips it from the incoming conditional, but the upstream's unsuffixed tag reaches the client on 304. Live, with the same `Accept-Encoding: br, gzip` on both requests:

| URL on `coding-configurator.wonder1.de` | 200 ETag sent back as `If-None-Match` | 304 ETag          |
| --------------------------------------- | ------------------------------------- | ----------------- |
| `/`                                     | `"m3-mxap1tny-gzip"`                  | `"m3-mxap1tny"`   |
| `/assets/index-yEnhLct2.js`             | `"6h4a-mxap1tnq-gzip"`                | `"6h4a-mxap1tnq"` |

The conditional gets 304, but a cache following RFC 9111 §4.3.4 cannot use a nonmatching strong validator to update its stored compressed response. Browser-specific impact was not measured. The weak API validator already used in `/projects/coding-configurator/src/api/apiEtagRespond.ts:25–40` is separate and unaffected by this mismatch.

**Fix:** Make the static validator consistent on 200 and 304 through Caddy (for example, weak validators for these static GET/HEAD revalidations if no strong semantics are needed; otherwise fix the edge response behavior). Test both the status and the validator round-trip at the edge. Qualify the current README claim at `/projects/coding-configurator/src/server/README.md:39–46` until verified.

## Live request matrix

`curl --compressed -H 'Accept-Encoding: br, gzip'` GET and corresponding HEAD. All ten URLs returned 200 with exactly one encoding and `Vary: Accept-Encoding`. Here `immutable` abbreviates `public, max-age=<seconds>, immutable`. No root response was made fresh-cacheable. A missing `.js` on each of these five hosts also returned 404 with `no-store`; the first finding affects a separate static SPA managed by the same generator.

| Host                             | `/` encoding / Cache-Control            | Sample JS path               | JS encoding / Cache-Control |
| -------------------------------- | --------------------------------------- | ---------------------------- | --------------------------- |
| `multisub.wonder1.de`            | gzip / no-store                         | `/assets/index-B9s8MH3P.js`  | br / immutable 31556952     |
| `coding-configurator.wonder1.de` | gzip / no-cache                         | `/assets/index-yEnhLct2.js`  | gzip / immutable 31536000   |
| `semesterkur.wonder1.de`         | br / public, max-age=0, must-revalidate | `/assets/index-Cb8nynsF.js`  | br / immutable 31556952     |
| `eventoren.wonder1.de`           | br / no-store                           | `/assets/routes-D_hlL4Wv.js` | br / immutable 31556952     |
| `multisub.contentoren.de`        | gzip / no-store                         | `/assets/index-BVt7ycE_.js`  | br / immutable 31556952     |

The known 20-byte HEAD length on some Caddy-encoded responses and the absence of a Brotli encoder in Caddy were not flagged. Production multisub uses a different asset hash than preview, and this live check does not establish that production runs app commit `d87163a4`.

## Other checks

- Reviewed `6e12bd8`, `1f973a8`, `ffe46150`, `d87163a4`, `6377f05`, `9c7498f`, and `0c728315`. Full-site OIDC still precedes terminal routes; path-scoped OIDC still precedes the public asset/fallback routes. Dotfile and static allowlist guards remain before serving. Proxy upgrade support was checked in the handler/source, not with a live WebSocket. Docs template responses use a separate existing handler chain, and non-project routes are not changed. The production snippet is imported only by `multisub.contentoren.de` (`/home/david/cs/caddy/config/Caddyfile:10–16,102–105`).
- No active references found to the removed multisub compressor, buffer reader, or obsolete asset-prepare script. Static cached variants and their HEAD handling are unchanged. The multisub prefix cleanup is already in `d87163a4`, despite the plan's trailing TODO. No regression found in the semesterkur headers cleanup or coding-configurator's weak API validator logic. Large authenticated dynamic responses were not sampled on live services.
- `bun test src/caddy/caddyConfigGenerate.test.ts`: 39 passed. No material new code-style violation found. The generator tests cover route order and shape, not the actual response behavior of Caddy; the findings above are the important gaps against the perf skill's caching and streaming rules.
- No application/config edits, authenticated E2E, browser/UI work, or deploys were performed. The loopback Caddy instance was stopped and its temporary config removed.
