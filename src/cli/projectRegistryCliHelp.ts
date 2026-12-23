export const projectRegistryCliHelp = `Usage: project-registry [--socket <path>] [--json] <command>

Commands:
  project list [--owner <owner>] [--section <name>] [--metadata <KEY[=VALUE]>]
  project get <name> [--owner <owner>]
  project create [--owner <owner>] [--name <name>] [--service <id>] [--ownership <ownership>] [--domain <hostname>] [options]
  project edit <name> [--owner <owner>] [--service <id>] [--ownership <ownership>] [options]
  project delete <name> [--service <id>] [--owner <owner>]
  project move <name> --owner <from> --to-owner <to> [--source-path-rewrite <fromPrefix>=<toPrefix>]
  project fix-acl <name>
  project reload <name> [--owner <owner>]
                      Re-read static roots' _redirects/_headers and reapply Caddy if changed
  zitadel project-owner claim <zitadelProjectId>
  project pages-domain list <name> [--owner <owner>]
  project pages-domain add <name> <hostname> --pages-project <project> [--purpose primary|www-redirect] [--owner <owner>]
  project pages-domain remove <name> <hostname> [--owner <owner>]
  project pages-domain adopt <name> <hostname> [--owner <owner>]
  perms [project] [--all] [--apply]
  delete --port <port>
  project history <name> [--owner <owner>] [--limit <n>]
  project access-logs <name> [--owner <owner>] [--limit <n>] [--before <cursor>]
  project route-check <name> [--owner <owner>] [--service <id>]
  history [--limit <n>]
  docs <path> [--http] [--owner <owner>]
  docs <name> <path> [--http]
  docs <path> selects owner by --owner, input file location, cwd, git worktree/main repo, then $USER
  docs <name> <path> requests docs from the explicitly named project
  In-cwd relative paths keep normalized hierarchy; absolute or outside-cwd paths publish by basename.
  Page paths allow only route-safe ASCII letters, digits, ., _, -, and /; index.md is reserved.
  Reusing a page path updates it within the owner's docs space.
  config [selector]
  regenerate [--force]    Reapply Caddy config; --force bypasses the route-drop guard
  status
  zone audit <zone> [--fix]  Audit a Tailscale-only zone (Cloudflare, registry rows, public Caddy)
  version             Show deployed backend and local CLI/library versions
  user default-domain get
  user default-domain set <domain>
  user default-domain unset
  user cloudflare-token set --token-stdin
  tailscale split-dns rollback (--state-file <path> | --owner <owner> --state-dir <dir>)
  dev up <project> [--dir <path>] [--root <path>] [--service <id>] [--ttl <ms>]
  dev down <project> [--dir <path>] [--all]
  dev ls
  port next
  svc status|start|stop|restart|enable|disable <project> [--service <id>]
  svc logs <project> [--service <id>] [-n <lines>] [-f]
  aot rebuild [<project>] [--all] [--force]

Project create/edit options:
  --port <port>              Upstream port (create allocates one when omitted)
  --domain <hostname>        Domain; repeat to provide multiple domains; defaults to the configured user domain
  --path <path>              Static/docs filesystem path (defaults to the current directory)
  --docs-path <path>         Docs filesystem root served by Caddy (absolute path; edit with --service)
  --name <name>              Project name (defaults to the path folder name)
  --service <id>             Service of the project to create, edit or delete (create defaults to 'default');
                             sibling services keep their domains, port, and Caddy settings
  --remove-service           Remove the managed service definition (edit requires --service); keep the service row
  --ownership <registry|external>
                              Service ownership; omitted edits preserve the selected service's ownership
  --no-dns                    Skip automatic Cloudflare DNS reconciliation for this create
  --kind <proxy|static|redirect>  Caddy route kind
  --redirect-to <url>        Redirect target for --kind redirect (path and query are kept; 308)
  --access <internal|external>
  --network-visibility <public|private>
  --docs | --no-docs
  --browse | --no-browse
  --disabled | --enabled
  --spa | --no-spa
  --header-up <K=V>          Upstream header; repeat to provide multiple headers
  --oidc-path <pattern>        OIDC-protected path (Caddy matcher); repeat to protect multiple paths
  --clear-oidc-paths          Clear all OIDC-protected paths (edit only; cannot combine with --oidc-path)
  --label <KEY=VALUE>        Project label; repeat to provide multiple labels
  --remove-label <KEY>       Remove a project label; repeat (edit only)
  --clear-labels              Clear all project labels (edit only)
  --dev-command "<argv>"     Service dev command override with {port}/{host} placeholders (edit with --service)
  --clear-dev-command        Remove the service dev command override (edit with --service)
  --service-command "<argv>" Managed service command with {port}/{host} (edit with --service); default derives
                              from the package.json dev script on the service port; on a new --service
                              id it adds a background worker with no port or domain
  --clear-service-command    Remove the managed service command (edit with --service)
  --service-env-file <rel>   Managed service env file relative to the project directory (edit with --service)
  --clear-service-env-file   Remove the managed service env file (edit with --service)
  --service-container <podman>
                              Run the managed service command ('podman run …') as a rootless container of the
                              service user (edit with --service); the unit adds --rm --replace --name and stop
  --clear-service-container  Run the managed service command directly again (edit with --service)
  --service-schedule-calendar "<expr>"  Run as a scheduled oneshot (systemd OnCalendar)
  --service-schedule-random-delay <span>  Random delay, e.g. 15min
  --clear-service-schedule   Remove the timer and run as a regular service
  --autostart | --no-autostart
                              Enable/disable the managed service at boot; required for the first definition
  --flush-interval <number>  Reverse proxy flush interval (-1 for immediate)

Managed Cloudflare Pages domains:
  project pages-domain add records the desired CNAME <hostname> -> <project>.pages.dev (proxied) with the project;
  the daemon reconciles it and refuses to overwrite a record it does not manage (conflicts show in status).
  --pages-project <project>   Cloudflare Pages project name (not a .pages.dev hostname)
  --purpose <primary|www-redirect>  Role of the hostname (default primary)
  remove deletes the managed CNAME; adopt takes over an existing CNAME that already matches the target.
  Projects under shared ownership need --owner shared.

Cloudflare credentials:
  user cloudflare-token set --token-stdin
                              Read one token line from stdin; never pass it as an argument

Dev servers (dark-gated; the daemon needs PROJECT_REGISTRY_DEV_ENABLED=true):
  dev up <project> [--dir <path>] [--root <path>] [--service <id>] [--ttl <ms>]
                              Start a server for the current checkout; prints DEV_URL and DEV_DIR.
                              Command: service dev.command, else the package.json dev script (vite/rsbuild/
                              next/astro run directly on the lease port), else 'bun run dev' with PORT/HOST.
                              The server is localhost-only (http://127.0.0.1:<port>, no hostname/DNS/Caddy
                              route) and reads .env.development; it never takes the preview port, so never
                              run 'bun run dev' on the preview port by hand. The lease expires automatically
                              at createdAt + ttl (default 4h); activity and re-running dev up never extend it.
  dev down <project> [--dir <path>] [--all]
                              Stop the checkout's server, or all your leases with --all
  dev ls                        List on-demand dev servers
  port next                     Print the port a new service would be allocated now (skips live listeners)
  --ttl <ms>                    Dev server hard lifetime in milliseconds from creation, up to 86400000,
                              default 14400000 (4h); activity never extends it (dev up only)
  --dir <path>                  Checkout directory (default: current directory; up/down only)
  --root <path>                 Dev root to use when <project> exists in several allowed roots (dev up only)
  --service <id>                Registry service whose dev.command to run (dev up only)

Managed services (dark-gated; the daemon needs PROJECT_REGISTRY_SERVICES_ENABLED=true):
  Registry-owned system units <project>-<service>.service run as the service user with the
  service's registry port. Allowed for the configured operators on every managed project.
  The *.wonder1.de preview is a production build: 'bun run preview:start' with the service
  env file '.env.preview' (projects not yet migrated still run their dev script). Refresh it with 'bun run preview:deploy', which restarts the unit
  via 'project-registry svc restart'.
  svc status <project> [--service <id>]     Show unit state for one or all managed services
  svc start|stop|restart <project> [--service <id>]
  svc enable|disable <project> [--service <id>]
                              Mutating actions are recorded in the managed-service audit log
  svc logs <project> [--service <id>] [-n <lines>] [-f]
                              journalctl output (default 100 lines, max 10000); -f follows
  aot rebuild [<project>] [--all] [--force]
                              Compile stale AOT preview binaries (preview:start with --aot-program-file)
                              and restart the ones compiled; --force compiles even when fresh. Prints
                              'ok|skipped|failed <project> <service>: …'; exits 1 on any failure. Rules:
                              'bun run preview:start' runs a script 'cd <dir> && bun --aot-program-file <path>' (AOT flag first);
                              svc start|restart always recompile the binary (never restart on failure); aot rebuild only
                              compiles stale ones unless --force.
                              .env.preview keys: BUN_AOT_ENTRY (default dist/origin/server.js), BUN_AOT_ENTRY_<NAME>,
                              BUN_AOT_COMPILE_ARGS, BUN_AOT_COMPILE_ARGS_<NAME> (NAME = .aot basename, uppercase).
                              Other command services declare their program: BUN_AOT_PROGRAM_<SERVICE_ID>=<dir>/<file>.aot
                              (relative to the project root; the compile runs in <dir>).

Split-DNS rollback (local admin command, no daemon round-trip):
  tailscale split-dns rollback --state-file <path>
  tailscale split-dns rollback --owner <owner> --state-dir <dir>
                              Restore owned split-DNS entries from a per-owner state file;
                              refuses on tailnet mismatch or externally changed entries.
                              Auth from TAILSCALE_TAILNET and TAILSCALE_API_KEY
                              (or TAILSCALE_ACCESS_TOKEN); optional TAILSCALE_API_BASE.

Tailscale-only zone guard (zone guard operators only; zones from PROJECT_REGISTRY_ZONE_GUARD_ZONES):
  zone audit <zone>          Classify every Cloudflare record of the zone (registry-private, allowed,
                              report-only, violation), every registry row serving a zone host publicly,
                              and every zone host matcher of the live public Caddy. Read-only.
  zone audit <zone> --fix    Delete violating Cloudflare records (never allowed/report-only), set public
                              registry rows private, regenerate Caddy, then re-audit.
                              Exit codes: 0 no violations remain, 1 audit or daemon failure,
                              2 usage error, 3 violations remain (after --fix: could not be fixed).

Shared-root permissions (local command, no daemon round-trip):
  perms [project] [--apply]
  perms --all [--apply]
                              Repair the caller's own files under /projects and /adaptive:
                              agent umask is 0077, so files created or copied there
                              (never from /tmp) lose group access for other users.
                              Defaults to the project of the current directory and
                              to a dry run; --apply repairs. Exits 1 when a dry run
                              finds repairs pending.

Project names:
  Start with a lowercase letter or digit; use only lowercase letters, digits, and hyphens.

Project list filters:
  --section <name>           Filter projects by section name (case-insensitive)
  --metadata <KEY[=VALUE]>   Filter by metadata/label key or key=value; repeat or comma-separate

Options:
  --socket <path>  Unix socket (then PROJECT_REGISTRY_SOCKET, then /run/project-registry/$USER.sock)
  --json           Emit a stable JSON envelope
  -h, --help       Show help
  -V, --version    Show local CLI version without contacting the daemon
  --verbose        Include local executable and runtime metadata with --version
`
