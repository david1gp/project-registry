// The daemon is a single process; serialize lease state transactions against
// the reaper and dev down. Startup and health checks run outside this lock.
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
