# Dev servers: hard TTL, full cleanup, localhost-only

## Goal

`project-registry dev up` servers are short-lived local helpers. They are automatically stopped and fully removed after a hard timer (default 4h). They no longer get hostnames, Caddy routes or any DNS. Shareable URLs for users come from preview servers (registry-managed projects with their own Caddy entries / Cloudflare DNS), which stay untouched.

## Decisions

- **Hard expiry from start**: a lease expires at `createdAt + ttlMs`. HTTP activity and re-running `dev up` no longer extend it (re-run on a live lease returns the existing lease unchanged, incl. its expiry).
- **Configurable TTL**: default 4h (`devLeaseDefaultTtlMs`). Daemon default overridable via env `PROJECT_REGISTRY_DEV_TTL_MS` (positive integer ms, max 24h). Per-lease `--ttl` stays (max 24h).
- **Expiry on in prod**: the expiry toggle is renamed to `PROJECT_REGISTRY_DEV_EXPIRY_ENABLED` (default `true`); the old `PROJECT_REGISTRY_DEV_IDLE_EXPIRY_ENABLED` is still read as a fallback alias. Prod env in `~/ds/wonder1-server/caddy/project-registry/project-registryd.env` sets it to `true`.
- **Full cleanup, automatic**: on expiry and on `dev down`, the daemon stops the systemd unit, removes any unit files / drop-ins it created, removes the lease's log files, and drops the tracking record. Cleanup steps are best-effort and idempotent; the reconcile loop (60s) retries leftovers. Never touch project directories or worktrees.
- **Localhost-only (no hostname/DNS)**: dev leases no longer derive/validate/store a hostname and no longer generate Caddy routes. `dev up` / `dev ls` show `http://127.0.0.1:<port>`. Remove `devHostnameClaimValidate`, the dev-lease Caddy route builder and activity-touch plumbing if they become unused. The tracking schema must still parse old records that contain `hostname` (ignore it).
- **Private wildcard DNS**: remove `PROJECT_REGISTRY_PRIVATE_DNS_WILDCARD_ZONES=wonder1.de` from config only if it exists solely for dev leases; if other features use it, keep it and just drop the dev-lease comment/usage.
- **Preview servers untouched**: Cloudflare DNS reconcile from project Caddy entries is unchanged.
- **E2E guide**: `preview-coding-configurator.wonder1.de` is retired (preview = production), so `/projects/coding-configurator/e2e/README.md` and other `/projects/*` docs use the localhost `DEV_URL`. Known gap: Zitadel apps have no localhost redirect URIs, so browser-login E2E on localhost needs a follow-up decision (not in scope).

## Key files

- `src/dev/devLeaseUpUseCase.ts`, `devLeaseDownUseCase.ts`, `devLeaseReconcile.ts`, `devLeaseRecordSchema.ts`, `devLeaseActivityTouch.ts`, `devHostnameClaimValidate.ts`, `devUnitStart.ts`, `devUnitStop.ts`
- `src/caddy/caddyConfigDevLeaseReconcileCreate.ts`
- `src/runtime/projectRegistryDaemonCreate.ts`, `projectRegistryDaemonConfigFromEnv.ts`
- `src/api/projectRegistryApiHandlerCreate.ts`, `src/cli/projectRegistryCli*.ts`
- `ops/migration/project-registryd.env`, `docs/20261117_preview_dev_split.md`
- `~/ds/wonder1-server/caddy/project-registry/project-registryd.env` (separate repo `/servers/dev-servers`)

## Tests

Run only targeted tests while implementing: `bun test src/dev`, `bun test src/caddy`, `bun test src/runtime/projectRegistryDaemonConfigFromEnv`, and for API/daemon `bun test src/api/projectRegistryApiHandlerCreate.test.ts -t dev` / `bun test src/runtime/projectRegistryDaemon.test.ts -t dev`. Full `bun test` + `bun run typecheck` only in the final verification task.

## Tasks

1. Hard expiry + configurable TTL + expiry toggle rename (core, config, CLI help, tests). Status: done (`expiresAt` in API/CLI output; config `dev.expiryEnabled`, `dev.defaultTtlMs`)
2. Full cleanup of unit files + logs on expiry/down (best-effort, idempotent, retried by reconcile). Status: done (units are transient `dev-<user>-<project>.service`, journal-only logs; `devLeaseCleanup` = stop + reset-failed; reconcile sweeps untracked registry-named units)
3. Localhost-only: drop hostname, Caddy dev routes, activity touch; update API/CLI output, docs. Status: done (unit env `DEV_URL=http://127.0.0.1:<port>`, `HOST=127.0.0.1`; generic `PRIVATE_DNS_WILDCARD_ZONES` support kept)
4. Prod config in `/servers/dev-servers`: enable expiry, drop dev wildcard DNS if dev-only; update E2E guide. Status: done (docs in /projects/* repos uncommitted). Config done in `/servers/dev-servers` (uncommitted; wildcard removed — dev-only; payload `registry-dev-expiry-env.bash`). E2E guide pending: `preview-coding-configurator.wonder1.de` is retired (coding-configurator preview = production); guide is `/projects/coding-configurator/e2e/README.md`, also `/projects/AGENTS.md` dev section. Deploy must strip stale `PROJECT_REGISTRY_PRIVATE_DNS_WILDCARD_ZONES` and `..._IDLE_EXPIRY_ENABLED` from live `/etc/project-registry/project-registryd.env`.
5. Final verification: full `bun test`, `bun run typecheck`, `bun run build`. Status: done
6. Commit, merge to main, deploy (`bun run deploy`), validate live: `dev up` → localhost URL, short `--ttl` lease is stopped & cleaned up. Status: done (live validated). Follow-up: `ops/deploy.sh` must use canonical `/servers/dev-servers` installer, not stale `~/leo_internal/dev-servers`.

## Current context

Merged to main (`9db51e5`), deployed. dev-servers `01813f78`.
