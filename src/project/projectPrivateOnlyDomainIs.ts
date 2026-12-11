import { projectDomainNormalize } from "./projectDomainNormalize.js"

/** Zones whose hosts are Tailscale-only for every owner: never public, never defaulted to public. */
const projectPrivateOnlyZones: readonly string[] = ["wonder1.de"]

/** True for the private-only zone apex and any host under it (`wonder1.de`, `app.wonder1.de`). */
export function projectPrivateOnlyDomainIs(domain: unknown): boolean {
  if (typeof domain !== "string") return false
  const normalized = projectDomainNormalize(domain)
  return projectPrivateOnlyZones.some((zone) => normalized === zone || normalized.endsWith(`.${zone}`))
}
