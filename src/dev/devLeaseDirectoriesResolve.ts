import type { DevRoot } from "./DevRoot.js"
import type { DevProjectFilesystem } from "./DevProjectFilesystem.js"
import type { DevLeaseRecord } from "./devLeaseRecordSchema.js"
import { devRootDirectoryResolve } from "./devRootDirectoryResolve.js"

/** Resolve old records on demand; retain them even when their root is unavailable. */
export async function devLeaseDirectoriesResolve(
  leases: readonly DevLeaseRecord[],
  roots: readonly DevRoot[],
  filesystem?: DevProjectFilesystem,
): Promise<DevLeaseRecord[]> {
  return Promise.all(
    leases.map(async (lease) => {
      if (lease.directory !== undefined) return lease
      const root = await devRootDirectoryResolve({
        roots,
        user: lease.projectKey.owner,
        project: lease.projectKey.name,
        ...(filesystem === undefined ? {} : { filesystem }),
      })
      return { ...lease, instance: "main", ...(root.success ? { directory: root.data.directory } : {}) }
    }),
  )
}
