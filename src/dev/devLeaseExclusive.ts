// The daemon is a single process; serialize the entire lease transaction,
// including unit startup and health checks, against the reaper and dev down.
let tail: Promise<void> = Promise.resolve()

export async function devLeaseExclusive<T>(operation: () => Promise<T>): Promise<T> {
  const previous = tail
  let release!: () => void
  tail = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  try {
    return await operation()
  } finally {
    release()
  }
}
