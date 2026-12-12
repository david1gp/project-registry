import { BlockList, isIP } from "node:net"

const tailnetRange = new BlockList()
tailnetRange.addSubnet("100.64.0.0", 10, "ipv4")

/** True for an IPv4 address in the Tailscale CGNAT range 100.64.0.0/10. */
export function tailscaleAddressIsTailnet(address: unknown): boolean {
  return typeof address === "string" && isIP(address) === 4 && tailnetRange.check(address, "ipv4")
}
