#!/usr/bin/env bash
set -euo pipefail

# Deploy via the canonical dev-servers checkout. The installer resolves its
# env payload relative to its own location, so running it from a stale clone
# (e.g. ~/leo_internal/dev-servers) would apply an outdated payload.
DEV_SERVERS_DIR="${DEV_SERVERS_DIR:-/servers/dev-servers}"
INSTALLER="$DEV_SERVERS_DIR/wonder1-server/caddy/install/wonder1ProjectRegistryInstallCli.ts"

if [[ ! -f "$INSTALLER" ]]; then
  printf 'ops/deploy.sh: installer not found: %s\n' "$INSTALLER" >&2
  printf 'ops/deploy.sh: set DEV_SERVERS_DIR to a canonical dev-servers checkout.\n' >&2
  exit 1
fi

# Warn (do not fail) if the checkout is behind its upstream.
if git -C "$DEV_SERVERS_DIR" fetch -q >/dev/null 2>&1; then
  behind_line="$(git -C "$DEV_SERVERS_DIR" status -sb 2>/dev/null | head -1 || true)"
  case "$behind_line" in
    *"[behind "*|*" behind "*)
      printf 'ops/deploy.sh: warning: dev-servers checkout is behind upstream (%s).\n' "$behind_line" >&2
      printf 'ops/deploy.sh: warning: consider: git -C %s pull\n' "$DEV_SERVERS_DIR" >&2
      ;;
  esac
else
  printf 'ops/deploy.sh: warning: could not fetch upstream for %s; deploying from local checkout.\n' "$DEV_SERVERS_DIR" >&2
fi

exec bun run "$INSTALLER" "$@"
