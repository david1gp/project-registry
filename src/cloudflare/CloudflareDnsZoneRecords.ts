import type { CloudflareDnsRecord } from "./CloudflareDnsRecord.js"

export type CloudflareDnsZoneRecords = {
  zone: {
    id: string
    name: string
  }
  records: CloudflareDnsRecord[]
}
