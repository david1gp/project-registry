import type { CloudflareDnsRecord } from "../cloudflare/CloudflareDnsRecord.js"
import type { Project } from "../project/Project.js"

export type ZoneAuditClassifyInput = {
  zone: string
  /** Every Cloudflare DNS record of the zone. */
  records: readonly CloudflareDnsRecord[]
  /** Ids of the zone's records the registry tracks as its own. */
  trackedRecordIds: readonly string[]
  /** All owners' registry rows. */
  projects: readonly Project[]
  /** Host matchers of the live public Caddy config. */
  caddyPublicHostnames: readonly string[]
  allowedHostnames: readonly string[]
  reportOnlyHostnames: readonly string[]
}
