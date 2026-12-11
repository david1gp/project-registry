/** Tailscale-only zone guard settings (daemon config `zoneGuard`). */
export type ZoneGuardConfig = {
  /** Zones whose hosts must stay Tailscale-only; registry rows in them are migrated to private. */
  zones: readonly string[]
  /** Exact hostnames whose public Cloudflare records are accepted. */
  allowedHostnames: readonly string[]
  /** Exact hostnames that are reported but never deleted by `--fix`. */
  reportOnlyHostnames: readonly string[]
  /** Socket users that may run `zone audit` (and `--fix`). */
  operators: readonly string[]
}
