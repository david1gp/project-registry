// Shared by the single daemon process, just like devLeaseExclusive's mutex.
// Entries are added under the lease lock and retained through all cleanup.
export const devLeaseStartsInFlight = new Set<string>()
