import type { CloudflareDnsFetch } from "./CloudflareDnsFetch.js"

export type CloudflareDnsReconcileOptions = {
  token: string
  hostname: string
  timeoutMs?: number
  signal?: AbortSignal
  fetch?: CloudflareDnsFetch
  apiBaseUrl?: string
} & (
  | { address: string; pagesProject?: never; managedRecordId?: never; adopt?: never }
  | { address?: never; pagesProject: string; managedRecordId?: string; adopt?: boolean }
)
