import { BlockList, isIP } from "node:net"

const nonPublicRanges = new BlockList()
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
] as const) {
  nonPublicRanges.addSubnet(network, prefix, "ipv4")
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
] as const) {
  nonPublicRanges.addSubnet(network, prefix, "ipv6")
}

/**
 * True when an A/AAAA record content is reachable from the public internet: anything outside loopback,
 * link-local, RFC 1918, CGNAT/Tailscale (100.64.0.0/10) and IPv6 ULA (including Tailscale fd7a:115c:a1e0::/48).
 * Non-IP content is treated as public so it can never pass as private.
 */
export function zoneGuardAddressIsPublic(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return !nonPublicRanges.check(address, "ipv4")
  if (family === 6) return !nonPublicRanges.check(address, "ipv6")
  return true
}
