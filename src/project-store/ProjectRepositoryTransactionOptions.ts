import type { ProjectKey } from "../project/projectKey.js"
import type { ProjectRepositoryMutationOptions } from "./ProjectRepositoryMutationOptions.js"

export type ProjectRepositoryTransactionOptions = ProjectRepositoryMutationOptions & {
  writes: unknown[]
  removals: ProjectKey[]
}
