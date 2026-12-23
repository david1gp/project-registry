# @adaptive-ds/project-registry

A project model for the machine-wide Adaptive Project Registry.

Package name follows the rest of the stack: `@adaptive-ds/` plus the folder name.

## Install

```bash
bun add @adaptive-ds/project-registry
```

## Usage

```typescript
import { projectList, projectNormalize } from "@adaptive-ds/project-registry"

const normalized = projectNormalize({
  owner: "david",
  name: "project-registry",
  description: "Adaptive project catalog",
})
if (!normalized.success) return normalized

console.log(projectList([normalized.data]).data.map((project) => project.name))
```

Project identity is the `(owner, name)` pair. Normalization validates the combined registry and Caddy model, and listing applies deterministic Software-compatible ordering. Fallible operations return a `Result` from `@adaptive-ds/result`.

## Preview vs dev servers

The `*.wonder1.de` preview serves a production build through a registry-managed
system unit (`<project>-<service>.service`): `bun run preview:start` with the
service env file `.env.preview` (projects not yet migrated still run their dev
script). Refresh it with `bun run preview:deploy`, which
restarts the unit via `project-registry svc restart`:

```bash
project-registry svc restart <project> --service <service>
```

Dev servers are separate: `project-registry dev up <project>` leases its own port
(localhost-only, `http://127.0.0.1:<port>`, no hostname/DNS/Caddy route), runs the
package.json `dev` script with `PORT`/`HOST` set, and reads `.env.development` —
never the preview port or `.env.preview`. The lease expires automatically at
createdAt + ttl (default 4h). Shareable URLs come from preview servers, never from
dev servers. Never run `bun run dev` on the preview port by hand.

Each user can run one dev server per checkout, including git worktrees anywhere
(e.g. `/tmp`), provided they belong to the project in an allowed dev root. Run
`dev up` in the checkout, or pass `--dir <path>`; the current directory is the
default. An invalid implicit cwd falls back to the registered main checkout
(`--root` selects the fallback); an invalid explicit `--dir` is an error. The output includes `DEV_DIR` and `DEV_URL`. `dev ls` shows `DIR` and
`INSTANCE`; the server receives `PROJECT_REGISTRY_DEV_INSTANCE` (`main` or
`wt<hash8>`, where hash8 is the first eight hex characters of the SHA-256 of
the checkout realpath), useful for separating data. The per-user live lease limit is set by
`PROJECT_REGISTRY_DEV_MAX_LEASES_PER_USER` on the daemon (default 8). While a server starts, `dev ls` shows its `starting` state; another `dev up` or `dev down` for that checkout asks you to retry. Abandoned starts are cleaned up after the health-check timeout.

Run `project-registry dev down <project>` from the same checkout (or use `--dir`)
to stop it; `--all` stops all your leases for that project. If the selected
checkout has no lease, a single remaining lease is stopped; multiple leases require
a directory or `--all`.

### Managed service stop settings

The managed service `service` object optionally accepts `killMode` (`control-group`,
`mixed`, or `process`) and `timeoutStopSec` (integer seconds, 1–86400). When
omitted, existing systemd, Convex, and container defaults remain unchanged.
Explicit values override the corresponding built-in settings. Changes to stop
settings reload systemd without restarting a running service.

### Rootless container services

A managed service can run a rootless Podman container as the service user
(`projects`) instead of a bun process. The row command is the `podman run …`
invocation (`{port}` is the registry port); the unit adds `--rm --replace
--name <project>-<service>`, readiness (`--sdnotify=conmon`), a delegated
cgroup, journal logging, and an explicit `podman stop`/`rm`:

```bash
project-registry project edit <project> --owner shared --service default \
  --service-container podman \
  --service-command "podman run --publish 127.0.0.1:{port}:8080 --volume /projects/<project>/data:/data:Z localhost/<image>@sha256:<digest> <args>" \
  --autostart
```

Container units keep `ProtectSystem=strict`, `ProtectHome=tmpfs`,
`PrivateTmp=yes` and `/servers` hidden, but drop `NoNewPrivileges` (setuid
`newuidmap` must write the user namespace maps) and bind the user's
`/run/user/<uid>` (`XDG_RUNTIME_DIR`). The service user needs subuid/subgid
ranges and lingering. Images live in its store
(`/home/projects/.local/share/containers/storage`, runroot
`/run/user/<uid>/containers`); load or build them there as that user. `svc
start|stop|restart|logs` work like for every other managed service. See
`docs/20261121_container_services.md`.

### Bun AOT previews

A preview may run a Bun AOT program instead of plain `bun`. The `preview:start`
script must then have this shape (the `cd` prefix is optional, `exec` is allowed):

```json
"preview:start": "cd .preview && bun --aot-program-file aot/web.aot"
```

Only `[cd <dir> &&] [exec] bun --aot-program-file <path> [program args…]` is supported. Bun
requires `--aot-program-file` to be the first argument, so any other Bun flag fails at startup:
put those in `BUN_OPTIONS` in `.env.preview` instead (the env file is the unit's environment, so
Bun reads it at runtime). The `<path>` must be relative, inside the project, and end in `.aot`. Any other AOT shape is
an error, never a silent plain start. Scripts without `--aot-program-file` keep running
as before.

Before `svc start|restart` (and before the reconcile that can itself restart units),
project-registry compiles the entry as the service user (`runuser`, umask 0002). `svc start|restart`
always compiles (it is the deploy path, and it ignores the freshness check below, so changes in any dist
chunk are picked up); `svc stop|enable|disable` never compile:

```
bun build --compile --aot --no-compile-runtime <BUN_AOT_COMPILE_ARGS> <entry> --outfile <path>.tmp
```

The `.tmp` file is renamed over `<path>`, and `<path>.bun-revision` receives `bun --revision`.
`aot rebuild` (without `--force`) only compiles a binary that is stale: missing, stamped with a different
Bun than the running one, or older than the entry. A compile failure aborts the action: the running process keeps
serving, and the error is returned. Plain-`bun` services are never compiled.

`.env.preview` (read as data, never evaluated; `KEY=value`, `#` comments, quotes) configures the compile:

| Key                           | Default                              | Meaning                                                   |
| ----------------------------- | ------------------------------------ | --------------------------------------------------------- |
| `BUN_AOT_ENTRY`               | `dist/origin/server.js`              | Source entry, relative to the `cd` directory              |
| `BUN_AOT_ENTRY_<NAME>`        | falls back to `BUN_AOT_ENTRY`        | Per-binary entry; wins over `BUN_AOT_ENTRY`               |
| `BUN_AOT_COMPILE_ARGS`        | empty                                | Extra `bun build` flags, shell-split (quotes group words) |
| `BUN_AOT_COMPILE_ARGS_<NAME>` | falls back to `BUN_AOT_COMPILE_ARGS` | Replaces the shared flags for that binary                 |

`<NAME>` is the `.aot` basename without `.aot`, uppercased, with every non-alphanumeric
character as `_` (`aot/web.aot` → `WEB`, `aot/my-worker.aot` → `MY_WORKER`). Example with an entry override:

```ini
BUN_AOT_ENTRY=src/server.ts
BUN_AOT_COMPILE_ARGS=--aot-allow-code-from-disk
```

A service with its own command (e.g. `bash ops/worker/run.bash`, which does preflight and then
`exec bun --aot-program-file worker.aot` in some directory) declares its AOT program in `.env.preview`:

```ini
BUN_AOT_PROGRAM_PREVIEW_WORKER=.preview/dist/worker/worker.aot   # <SERVICE_ID> uppercased, non-alphanumerics as _
BUN_AOT_ENTRY_WORKER=src/archive/worker/entry.ts                 # relative to the program's directory
```

The path is relative to the project root, must end in `.aot`, and the compile runs in its directory (like
`cd <dir> &&`). The service is then compiled on `svc start|restart` and listed by `aot rebuild` exactly like a
`preview:start` AOT preview; the wrapper script itself is never parsed.

After a Bun upgrade on the host, refresh every AOT preview:

```bash
project-registry aot rebuild --all          # or: project-registry aot rebuild <project> [--force]
```

Each service prints one line: `ok` (compiled and restarted), `skipped` (already fresh), or
`failed` (with the reason). The command exits 1 when any line failed; `--force` compiles even
fresh binaries. Plain-`bun` previews are not listed.

## Asynchronous history backup

With `PROJECT_REGISTRY_GIT_PUSH=true`, daemon mutations commit locally and return
`push: { requested: true, status: "queued" }`. Remote Git latency or failure does not
block CLI/API mutations. One background worker per repository pushes the latest
committed HEAD to the configured branch's upstream (no force push or rebase),
coalescing commits received during a push into one follow-up push.

Failures remain visible in `project-registry status` (including a `WARNING` line)
and `project-registry status --json`, under `data.historyPush` in the existing
`GET /api/v1/caddy/status` response. Fields include pending/in-flight state,
last attempt/success times (epoch milliseconds), last pushed revision, last error,
consecutive failure count, and the last observed local ahead count (`null` when
unknown). This is in-memory operational state, not a durable audit log.

Failed pushes retry after 30 seconds, 2 minutes, then 10 minutes (capped); a new
commit triggers an immediate retry. Startup checks the local upstream-tracking
ref for unpushed commits to catch up after a restart. This check does not fetch
or contact the remote. Errors are also logged through the daemon logger:

```bash
sudo journalctl -u project-registryd.service --since '30 minutes ago' --no-pager | grep 'history push'
```

The worker captures an immutable committed SHA under the mutation lock, then
releases the lock before all push/verification network I/O. Push updates remote
tracking refs atomically and does not touch the worktree or index. Shutdown
cancels future retries without waiting for network I/O; startup recovers any
remaining local commits. Direct, short-lived library consumers keep synchronous
`autoPush: true` unless they explicitly opt into `asyncPush: true` and own the
returned repository's `historyPush.start(logger)` / `stop()` lifecycle. Offline
migration defaults to no push, unchanged.

## Default user domains

Each owner can persist a default base domain in the Git-backed registry with the CLI:

```bash
project-registry user default-domain get
project-registry user default-domain set example.com
project-registry user default-domain unset
```

`set` is an upsert. `unset` persists an explicit unset decision, so it suppresses the environment fallback for that owner. Project defaults resolve in this order: explicit project domains, the persisted user decision, the environment fallback, and then no domain.

Repositories without a stored user decision can use the environment fallback, configured as JSON in `PROJECT_REGISTRY_DEFAULT_USER_DOMAINS`:

```bash
PROJECT_REGISTRY_DEFAULT_USER_DOMAINS='{"leo":"leonardomora.de"}'
```

Creating project `api` for `leo` without `--domain` assigns `api.leonardomora.de`. Explicit domains continue to override the configured default. The API equivalents are:

```text
GET    /api/v1/users/:owner/default-domain
PUT    /api/v1/users/:owner/default-domain
DELETE /api/v1/users/:owner/default-domain
```

`PUT` accepts `{ "expectedRevision": "...", "domain": "example.com" }`; `DELETE` accepts `{ "expectedRevision": "..." }`.
The `GET` response reports the effective `domain`, its `source` (`explicit`, `environment`, or `none`), and the registry `revision`. JSON CLI output preserves the complete response or mutation data, including the revision.

## Managed docs publishers

The daemon optionally accepts `PROJECT_REGISTRY_DOCS_PUBLISHERS` as a JSON object mapping owners to usernames allowed to publish managed docs for them:

```bash
PROJECT_REGISTRY_DOCS_PUBLISHERS='{"leo":["david"]}'
```

This grants only docs publication, not access to the owner's other API endpoints. An unset or empty value grants no additional access.

## Project static ACL repair

Repair Caddy's filesystem access for all static service roots in a project with the authenticated daemon API:

```bash
project-registry project fix-acl <name>
```

The CLI reports each repaired root and entry count. If Caddy runs as root, repair is unnecessary and the CLI says so;
the daemon does not inspect or modify the filesystem in that mode. Non-root repair currently supports the `caddy`
identity; another configured non-root identity fails explicitly before filesystem access. The daemon authorizes the
project owner and derives filesystem roots from its canonical static services; the CLI accepts no filesystem paths.
Use `--json` for the structured per-root results. API errors (including projects without static services and individual
ACL failures) are returned with their actionable message and optional hint.

## Static Pages rules (`_redirects`, `_headers`)

`kind: static` services honour Cloudflare Pages' `_redirects` and `_headers` files in their root. The daemon reads
them (as root, never following a symlinked file, max 2 MiB) whenever it generates the Caddy config and emits routes in
this order: Pages control-file and dotfile deny → `/__preview/health` → redirects → headers → static files.

- `_redirects`: `from to [status]` per line, `#` comments. Status 301/302/303/307/308 (default 302) redirects; the
  request query is kept unless `to` has its own `?`/`#`. Status 200 rewrites to a site path (no proxying). `*` is a
  splat (`:splat` in `to`, at most one), `:name` matches one path segment. First match wins; at most 2000 static and
  100 dynamic rules, 1000 characters per rule.
- `_headers`: an unindented path pattern (same syntax), then indented `Name: value` lines (added; several matching
  rules all apply, in file order) and `! Name` lines (removed). Rules match the requested path (also after a 200
  rewrite) and apply to responses that serve an existing file (incl. clean URLs and the SPA fallback), not to
  redirects or the 404 page. At most 100 rules.
  `_headers` values win over the default `Cache-Control` handling.
- Unsupported or invalid lines (other statuses, absolute-URL patterns, query matching, `{`/`}`/`\` in patterns, …) are
  skipped and logged in the daemon journal with file, line and reason; braces in targets/values are escaped, never
  expanded as Caddy placeholders.

Freshness: the files are re-read on every generation, including the periodic one (60 s by default), and Caddy is
reloaded only when the generated config changed. Deploy scripts apply new rules immediately with:

```bash
project-registry project reload <name> [--owner shared]
```

It requires project write access, fails with 409 for projects without static services and with 503 when Caddy did
not apply the config.

Static rows also mirror Pages' HTML URL handling: `/foo/` answers 308 `/foo` when only `foo.html` exists, `/foo`
answers 308 `/foo/` when only `foo/index.html` exists (query kept), and with `spa: true` every missing path gets
`index.html` except `/assets/*` and asset-looking extensions (`.js`, `.css`, `.map`, images, fonts, `.json`, `.txt`,
`.xml`, media, `.pdf`), which stay 404.

Requests for an existing `.html` file get Pages' canonical 308 (query kept): `/index.html` → `/`,
`/foo/index.html` → `/foo/`, `/foo.html` → `/foo`. A missing `.html` path is a plain 404, and the internal target of a
`_redirects` 200 rewrite is served, not redirected. Every 404 of a static row (404.html body, plain 404, denied control
files and dotfiles) sends `Cache-Control: no-store` and never `_headers` values.

## Managed Cloudflare Pages domains

A project can own explicit Cloudflare Pages custom-domain DNS records (`CNAME <hostname>` → `<pages-project>.pages.dev`, proxied).
The desired list is stored with the project; the daemon reconciles it and deletes only records it manages.

```bash
project-registry project pages-domain list <name> [--owner shared]
project-registry project pages-domain add <name> <hostname> --pages-project <project> [--purpose primary|www-redirect] [--owner shared]
project-registry project pages-domain remove <name> <hostname> [--owner shared]
project-registry project pages-domain adopt <name> <hostname> [--owner shared]
```

API (authenticated like project edits, `expectedRevision` required for mutations):

- `GET /api/v1/users/<owner>/projects/<name>/pages-domains` → `{ revision, pagesDomains }`
- `POST …/pages-domains` with `{ expectedRevision, hostname, pagesProject, purpose }`; an identical re-add is unchanged
- `DELETE …/pages-domains/<hostname>` with `{ expectedRevision }`
- `POST …/pages-domains/<hostname>/adopt` queues adoption of an existing CNAME that already matches the target

Callers may change Pages domains only where they may already edit the project (shared-owner rules included).
A hostname served by any project's Caddy route or listed as another project's Pages domain is refused (409). The
zone must be accessible to the owner's Cloudflare credential; a missing zone or a conflicting unmanaged record shows
up in `project-registry status` (DNS errors) and is never overwritten. `adopt` only queues; check status for the outcome.

## Publishing documentation

`docs <path>` always reads a local Markdown file (relative paths are resolved from the current directory) and publishes it to the authenticated owner's documentation space. It does not inspect the current directory's project registration or docs settings:

```bash
project-registry docs README.md
```

Relative input paths that resolve within the current working directory become normalized logical page paths and preserve their hierarchy (`./guide/intro.md` publishes as `guide/intro.md`, and `docs/../guide.md` as `guide.md`). A leading `docs/` segment is stripped, so `docs/guide.md` publishes as `guide.md` and serves at `/docs/guide.md` instead of `/docs/docs/guide.md`. Absolute inputs and relative inputs that resolve outside the current directory publish under their basename, so `../guide.md` publishes as `guide.md`. Logical paths accept only route-safe ASCII letters, digits, dots, underscores, hyphens, and `/`; source paths may contain `..`, but the generated logical path never traverses. Publishing the same logical path again updates that page for the owner, even when the source file is elsewhere. The generated `index.md` is reserved and cannot be published as a page. The CLI prints the published document URL and index URL.

For local publication, owner selection uses `--owner` first, then the longest matching configured path for the input file's directory (including its realpath), then the current directory (including its realpath and valid shell `PWD`). If neither matches, it checks the main Git repository path for the file directory and then the current directory, including linked worktrees with missing Git metadata. Finally it falls back to `$USER`. Rules are read from `$XDG_CONFIG_HOME/project-registry/config.json` (or `~/.config/project-registry/config.json`) as `{ "docs": { "rules": [{ "paths": ["/adaptive"], "owner": "leo" }] } }`; `~` expands to `$HOME`.

Use `project-registry docs <name> <path>` for explicit legacy project-hosted URL lookup. This two-argument form remains separate from local publication and honors `--http` as before.

## Cloudflare DNS credentials

When the daemon's Cloudflare DNS integration is enabled, it reads the credential for each project owner from:

```text
/etc/project-registry/cloudflare/{owner}.env
```

Set `PROJECT_REGISTRY_CLOUDFLARE_CREDENTIALS_DIR` to use another absolute directory. Each file may contain
`CLOUDFLARE_API_TOKEN=value` or the `CF_API_TOKEN=value` alias; the preferred name wins. Files are parsed as simple
assignments and are never executed or sourced. A missing owner file defers that owner's DNS work for retry, and a
global `CLOUDFLARE_API_TOKEN` or `CF_API_TOKEN` environment variable is not used as a fallback.

Set `PROJECT_REGISTRY_CLOUDFLARE_DNS_ENABLED=false` to disable DNS reconciliation explicitly. The default is enabled,
but no DNS request is made until the relevant owner's credential is available.

DNS reconciliation only reads zones and manages DNS records. Owner tokens need Zone Read and DNS Edit access for
the intended zones; Zone Settings and Zaraz permissions are not required. Reconciliation no longer changes email
obfuscation or Zaraz configuration. Configure those unrelated zone settings separately if needed.

### DNS health and diagnostics

Project creation, editing, and deletion save the registry first and reconcile DNS asynchronously. A successful
mutation means the registry was saved, not that Cloudflare accepted the DNS changes. Check both Caddy and DNS with:

```bash
project-registry status
project-registry status --json
```

Status includes DNS queue counts and current failures or deferrals, including unavailable owner credentials, pending
server-IP discovery, tracking failures, and Cloudflare errors. JSON adds a `cloudflareDns` field to the existing Caddy
status data. Queue counts are daemon-wide; project/record diagnostics are scoped to the authenticated owner, while
global tracking failures remain visible. Older daemons that omit DNS status must not be interpreted as reporting healthy
DNS. DNS status is in-memory operational state; it is rebuilt on restart rather than being a durable audit history.

On an edit, the daemon reconciles and durably tracks all replacement public records before deleting the project's
obsolete tracked records. Failed or partial replacement creation retains the old records for retry, including after a
restart. A project deletion or removal of all public domains can still retire records without needing a server IP.
Only previously tracked records are eligible for verified deletion; external services and `pages.dev` remain protected.

Daemon logs use the `cloudflare DNS` prefix and include structured operation/outcome and project/hostname context,
with retry information and HTTP status/Cloudflare numeric error codes when available. Success/recovery transitions
are logged without repeating unchanged DNS successes every scan. Logs and status never include tokens, authorization
headers, raw Cloudflare response bodies/messages, or credential-file contents. With administrator log access:

```bash
sudo journalctl -u project-registryd.service --since '30 minutes ago' --no-pager \\
  | grep 'cloudflare DNS'
```

For authentication/permission failures, update the affected owner's token and verify its zone scope. For rate limits
or temporary Cloudflare failures, inspect the retry information rather than repeatedly editing the registry. A failed
tracking read/write requires fixing the daemon's tracking storage before safe reconciliation can resume.

### Updating an owner token

The supported user workflow reads the token from stdin, so the secret is not placed in process arguments or shell
history:

```bash
secret-manager cloudflare-token | project-registry user cloudflare-token set --token-stdin
```

Use `--json` for the safe response envelope or `--socket <path>` to select a daemon socket. Human output is
`updated cloudflare-token`; JSON output is `{ "success": true, "data": { "updated": true } }`.

The authenticated API operation is:

```text
PUT /api/v1/users/{owner}/cloudflare-token
{ "token": "<token supplied in the request body>" }
```

It returns `{ "success": true, "data": { "updated": true } }`. There is no token get/list endpoint. The owner is
bound to the authenticated CLI socket user or HTTP session; a request cannot update another owner.

The library exports the privileged daemon-side filesystem component, not a general user credential client:

```typescript
import {
  projectRegistryDaemonCloudflareCredentialsCreate,
  projectRegistryDaemonCloudflareCredentialsFilesystemDefault,
} from "@adaptive-ds/project-registry"

const credentialsR = projectRegistryDaemonCloudflareCredentialsCreate({
  directory: "/etc/project-registry/cloudflare",
  filesystem: projectRegistryDaemonCloudflareCredentialsFilesystemDefault(),
})
if (!credentialsR.success) return credentialsR
const updatedR = await credentialsR.data.tokenSet(owner, token)
```

Only the privileged daemon should construct this factory and call `tokenSet`; normal users should use the authenticated
CLI or API. Updating a token does not immediately reconcile DNS. The next DNS operation reads the updated owner file.

## Tailscale-only zone guard

Guarded zones (`PROJECT_REGISTRY_ZONE_GUARD_ZONES`, default `wonder1.de`) are reachable only over Tailscale: no public
Cloudflare record, no host matcher in the public Caddy, and no registry row that serves them publicly.

- **Row migration.** On every daemon start, rows with a route (enabled or disabled) that serves a guarded-zone host with
  `networkVisibility: public` or unset are rewritten to `private` in one history commit (actor
  `project-registryd:zone-guard`), logged as `zone guard migration outcome=privatized owner=… project=… hostnames=…`.
  The migration is idempotent; compliant rows are never rewritten.
- **Audit.** `project-registry zone audit <zone> [--fix] [--json]` (CLI → `GET`/`POST /api/v1/zones/{zone}/audit`, Unix
  socket only) runs inside the daemon over all owners' rows. Only socket users listed in
  `PROJECT_REGISTRY_ZONE_GUARD_OPERATORS` may call it (`403 zones.forbidden` otherwise); a zone that is not guarded
  returns `404 zones.not-guarded`; an unreadable Cloudflare zone, repository or public Caddy admin returns
  `503 zones.unavailable` (fail closed).

Every Cloudflare record of the zone is classified, first match wins:

| Classification     | Rule                                                                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `report-only`      | hostname in `PROJECT_REGISTRY_ZONE_GUARD_REPORT_ONLY_HOSTS`; reported, never deleted                                                                                 |
| `allowed`          | hostname in `PROJECT_REGISTRY_ZONE_GUARD_ALLOWED_HOSTS`; CNAME to `*.r2.dev` (R2 custom domain); TXT/MX/CAA/NS/SRV on the apex; TXT on a `_`-label (ACME/DMARC/DKIM) |
| `violation`        | other non-address records; Cloudflare tunnel CNAMEs; proxied records; a private row's record pointing to a public IP                                                 |
| `registry-private` | registry-tracked, unproxied A/AAAA of a private row pointing to a non-public (tailnet/RFC 1918) address                                                              |
| `violation`        | everything else (untracked A/AAAA/CNAME, records for public rows)                                                                                                    |

In addition, each enabled public (or unset) registry route serving a zone host and each zone host matcher in the live
public Caddy config (`caddyInstances.public.adminUrl`, else `PROJECT_REGISTRY_CADDY_ADMIN_URL`) is a `violation`.

`--fix` sets those rows private (same migration as above), deletes violating Cloudflare records (each is re-verified
unchanged before `DELETE`; `allowed`/`report-only`/`registry-private` are never touched), regenerates Caddy when the
public Caddy served zone hosts, then re-audits. Every correction is logged (`zone guard fix outcome=…`).

Output: a table by default; `--json` prints `{ "success": true, "data": { zone, fix, violations, fixed, reportOnly,
allowed, registryPrivate, errors } }`, where `violations` are the ones that remain (after `--fix`: could not be fixed)
and `errors` lists failed corrections.

Exit codes: `0` no violations remain · `1` audit, authorization or daemon failure · `2` usage error · `3` violations
remain.

```bash
project-registry zone audit wonder1.de --json        # read-only
project-registry zone audit wonder1.de --fix --json  # correct, then re-audit
```

## One-time managed systemd unit rename

After deploying the daemon version that prepares marked replacement units, run the migration on the host as root. The default is read-only and shows snapshots and unpaired units:

```sh
sudo bun ops/unit-rename-migrate.ts --dry-run
sudo bun ops/unit-rename-migrate.ts --only proj-myproject-web.service
sudo bun ops/unit-rename-migrate.ts --apply --only proj-myproject-web.service
sudo bun ops/unit-rename-migrate.ts --apply
```

A timer and its service are migrated together; `--only` accepts either old or new unit name. Unpaired marked units are skipped. The script records original enablement and activity in `/var/lib/project-registry/unit-rename-state.json` before making changes; retain this file across retries. `--state-file` and `--unit-dir` override those paths. The script uses a single reload before cutover and another after cleanup. Do not run multiple instances concurrently.

For an active service, readiness requires the new unit to be active for a five-second stability window. If its unit file has `Environment=PORT=`, the port must listen with PIDs in the new unit's cgroup (including child cgroups), both before and after the window. Known rootless forwarding helpers (`rootlessport`, `pasta`, `slirp4netns`) may live outside that cgroup; they are accepted only while the legacy unit is verified inactive. A service without `PORT` has no socket ownership check, even if it listens on a fixed port (including the TTS services); verify those services separately. Timers require an active state and a next elapse. Before enabling the new identity, the script disables the legacy identity; interruption is journaled and rollback restores its original enablement. Cleanup rechecks both identities and retains legacy files if state has drifted.

The transferred enablement and activity are cutover-time state, not a persistent override of `autostart`. After migration, daemon startup reconciliation reapplies managed `autostart` settings just as it did for the legacy `proj-*` units; an inactive or disabled autostart unit can therefore be started or enabled on a later daemon restart.

Each group is stopped and verified inactive before its replacement starts. A fixed-port replacement is checked using `ss`: the port is read from the renderer's `Environment=PORT=<number>` directive, including for commands containing a substituted `{port}`. Other services are checked with systemd; active timers also need a next elapse. `--timeout <seconds>` changes the default 60-second readiness deadline. Inactive originals are not started; enablement is transferred separately. Timer stamps retain their mtime.

On startup/readiness/enablement failure, the script stops and verifies both replacement units before restarting originally active legacy units. If replacement quiescence cannot be verified it records `failed-uncertain` and does **not** restart the legacy units; investigate before retrying. Original unit files remain until successful cutover. Rerunning `--apply` resumes interrupted groups without resnapshotting; add `--retry-failed` to retry failed groups. Review the final table and systemd state after each run. A failed stop or a partial cleanup may require operator investigation; never delete the state file to force a retry.

## Scripts

- `bun run dev` watch tests
- `bun run test` run tests once
- `bun run build` emit `dist/`
- `bun run format` bun fmt
- `bun run lint` bun lint
- `bun run release` version, changelog, GitHub release, then deploy (the release commit, so the daemon serves the released tree; `--no-deploy` skips)
- `bun run deploy` deploy the working tree without releasing

## License

MIT
