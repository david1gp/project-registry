// Caddy var set by a `_redirects` 200 rewrite. Later Pages handling (other
// `_redirects` rules, `.html` canonicalization) must not act on the rewritten path.
export const caddyPagesRewrittenVar = "pages_rewritten"
