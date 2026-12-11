import type { Project } from "../project/Project.js"
import { projectCaddyEntries } from "../project/projectCaddyEntries.js"
import { projectDomainNormalize } from "../project/projectDomainNormalize.js"
import { zoneGuardHostnameInZone } from "./zoneGuardHostnameInZone.js"

/**
 * Zone hostnames an enabled route of the row serves, split by effective visibility. An unset visibility is
 * served publicly by Caddy and Cloudflare DNS, so it counts as public here.
 */
export function zoneGuardProjectHostnames(
  project: Project,
  zone: string,
): { publicHostnames: string[]; privateHostnames: string[] } {
  const publicHostnames = new Set<string>()
  const privateHostnames = new Set<string>()
  for (const entry of projectCaddyEntries(project)) {
    if (entry.caddy.disabled === true) continue
    const target = entry.caddy.networkVisibility === "private" ? privateHostnames : publicHostnames
    for (const domain of entry.caddy.domains) {
      const hostname = projectDomainNormalize(domain)
      if (zoneGuardHostnameInZone(hostname, zone)) target.add(hostname)
    }
  }
  return { publicHostnames: [...publicHostnames].sort(), privateHostnames: [...privateHostnames].sort() }
}
