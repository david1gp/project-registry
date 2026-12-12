/**
 * Exact private hostname served by another tailnet machine: the private
 * resolver answers `hostname` with `address` (a Tailscale CGNAT address), so
 * tailnet clients reach that machine directly without a public DNS record.
 */
export type TailscaleDnsmasqStaticRecord = {
  hostname: string
  address: string
}
