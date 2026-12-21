/**
 * Whether `<program>.aot` must be compiled again. Stale when it is missing,
 * when its stamp (`bun --revision` at compile time) differs from the Bun that
 * runs the service now, or when the entry was written after the binary.
 */
export function managedServiceAotIsStale(options: {
  /** Undefined when the `.aot` file does not exist. */
  outputMtimeMs?: number
  /** Trimmed content of `<program>.bun-revision`; undefined when missing. */
  stamp?: string
  entryMtimeMs: number
  revision: string
}): boolean {
  if (options.outputMtimeMs === undefined) return true
  if (options.stamp !== options.revision) return true
  return options.outputMtimeMs < options.entryMtimeMs
}
