import { createResult, createResultErrorCode, type Result } from "#result"
import { projectDomainNormalize } from "./projectDomainNormalize.js"

/**
 * Static owner-to-zones map for self-serve private (Tailscale) DNS. One
 * Explicit grants only: an owner may only claim exact hosts inside their
 * allowed zones. Future zones are not self-serve (code change first).
 */
export const projectTailscaleZonePolicy: Readonly<Record<string, readonly string[]>> = {
  leo: ["wonder1.de"],
  shared: ["david-siewert.com", "wonder1.de"],
  david: ["david-siewert.com", "wonder1.de"],
  musa: ["covux-design.de"],
  tim: ["wonder1.de"],
  mit: ["wonder1.de"],
  andres: ["wonder1.de"],
  moses: ["wonder1.de"],
}

/**
 * Zone-to-environment-variable bindings for private-Caddy DNS-01. The
 * credential that solves a challenge is a property of the zone (one Cloudflare
 * account per zone), never of the claiming owner: an owner may only name zones
 * from the policy above, and each zone maps to the service EnvironmentFile
 * variable that holds its token. A zone without a binding fails closed.
 */
export const projectTailscaleZoneTokenEnvVars: Readonly<Record<string, string>> = {
  "wonder1.de": "CLOUDFLARE_API_TOKEN",
  "david-siewert.com": "CLOUDFLARE_API_TOKEN_DAVID_ZONES",
}

/**
 * Validate a private-DNS zone claim. Accepts exact hosts inside the owner's
 * zones (multi-level names included) and returns the owning zone. Rejects
 * cross-zone claims, apex/bare-zone names, and wildcard inputs with a
 * message naming the owner's allowed zones.
 */
export function projectTailscaleZoneClaimValidate(
  owner: unknown,
  hostname: unknown,
  op = "projectTailscaleZoneClaimValidate",
): Result<string> {
  const ownerName = typeof owner === "string" ? owner.trim() : ""
  if (ownerName === "") return createResultErrorCode(op, "project owner is required", "request.invalid")
  if (typeof hostname !== "string" || hostname.trim() === "") {
    return createResultErrorCode(op, `owner "${ownerName}" cannot claim an empty private domain`, "request.invalid")
  }

  const normalized = projectDomainNormalize(hostname)
  if (normalized === "") {
    return createResultErrorCode(op, `owner "${ownerName}" cannot claim an empty private domain`, "request.invalid")
  }

  const zones = projectTailscaleZonePolicy[ownerName] ?? []
  if (zones.length === 0) {
    return createResultErrorCode(
      op,
      `owner "${ownerName}" has no Tailscale zones: private domain "${normalized}" cannot be claimed`,
      "request.invalid",
    )
  }

  const allowed = zones.join(", ")
  if (normalized.includes("*")) {
    return createResultErrorCode(
      op,
      `private domain "${normalized}" is a wildcard: wildcards are forbidden; claim an exact host inside ${allowed}`,
      "request.invalid",
    )
  }
  if (zones.includes(normalized)) {
    return createResultErrorCode(
      op,
      `private domain "${normalized}" is the apex of Tailscale zone "${normalized}": apex names are never user-claimable; claim an exact host inside ${allowed}`,
      "request.invalid",
    )
  }

  const owning = zones.find((zone) => normalized.endsWith(`.${zone}`))
  if (owning !== undefined) return createResult(owning)
  return createResultErrorCode(
    op,
    `owner "${ownerName}" cannot claim private domain "${normalized}": allowed Tailscale zones: ${allowed}`,
    "request.invalid",
  )
}
