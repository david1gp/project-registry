# Preview/dev split

The `*.wonder1.de` preview and `project-registry dev up` servers are separate
deployments that must never share a port, domain, or env file.

## Preview: production build on the managed service

- The preview is a registry-managed system unit, `proj-<project>-<service>.service`,
  rendered by `src/managed-service/managedServiceUnitRender.ts`.
- It runs `bun run preview:start` (a production server on `$HOST:$PORT`) with the
  service env file `.env.preview`, which holds the preview (production-build) values.
- Refresh after merging: `bun run preview:deploy` builds the production bundle and
  restarts the unit via `project-registry svc restart <project> --service <service>`.
- Disabled routes are not served by Caddy (`src/caddy/caddyConfigGenerate.ts`
  skips them), but they still own their port: `projectPortNext`,
  the sibling allocator in `projectCanonicalNormalize`, and `devPortAllocate` all
  reserve disabled-owned ports, so re-enabling a route can never collide with a
  port handed out while it was disabled.

## Dev: leased localhost port via `dev up` (localhost-only, hard TTL)

- `project-registry dev up <project>` leases its own port (pool 3000–3999, skipping
  registry row ports, other lease ports, and disabled-owned ports), with `PORT` and
  `HOST=127.0.0.1` set. Dev servers are localhost-only: `DEV_URL` is
  `http://127.0.0.1:<port>`; they get no hostname, no Caddy route, and no DNS.
  Shareable URLs for users come from preview servers, never from dev servers.
- One server per checkout per user: run `dev up` in the main checkout or any git
  worktree of the project, including under `/tmp`. The cwd selects the checkout;
  `--dir <path>` overrides it. The checkout must belong to a project in an allowed
  dev root. An invalid implicit cwd falls back to the registered main checkout
  (`--root` selects the fallback root); an invalid explicit `--dir` is an error.
  `dev up` prints `DEV_DIR` and `DEV_URL`; `dev ls`
  shows `DIR` and `INSTANCE`. The unit receives `PROJECT_REGISTRY_DEV_INSTANCE`
  (`main` or `wt<hash8>`, with hash8 the first eight hex characters of SHA-256
  of the checkout realpath). The daemon's `PROJECT_REGISTRY_DEV_MAX_LEASES_PER_USER`
  limits live leases per user (default 8).
- `dev down <project>` selects the cwd checkout or `--dir`; if it has no lease,
  the only remaining lease is stopped, or multiple leases require a selection.
  `dev down <project> --all` stops all your leases for that project.
- The lease expires automatically at `createdAt + ttlMs` (default 4h); HTTP activity
  and re-running `dev up` never extend it. On expiry and on `dev down` the daemon
  stops the unit and drops the tracking record (best-effort, idempotent, retried by
  the 60s reaper).
- The Vite dev server reads `PORT`/`HOST` from env, and `.env.development` is the
  dev server's own file — a copy of `.env.preview` with dev origins, ports, and
  domains. Dev tooling, `dev` scripts, CLIs, and tests keep reading it.
- Never run `bun run dev` on the preview port by hand; many Vite configs hardcode
  the preview port with `strictPort`, which collides instead of failing over.
