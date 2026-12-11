import { projectDomainNormalize } from "../project/projectDomainNormalize.js"

/** True for the zone apex and any hostname below it (`example.test`, `app.example.test`). */
export function zoneGuardHostnameInZone(hostname: string, zone: string): boolean {
  const normalizedHost = projectDomainNormalize(hostname)
  const normalizedZone = projectDomainNormalize(zone)
  if (normalizedZone === "") return false
  return normalizedHost === normalizedZone || normalizedHost.endsWith(`.${normalizedZone}`)
}
