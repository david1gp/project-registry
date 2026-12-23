import { createResult, type PromiseResult } from "#result"
import type { ProjectUseCaseOptions } from "./ProjectUseCaseOptions.js"

/** Ports that a live listener holds right now; empty when the daemon did not wire a listener probe. */
export async function projectListeningPortsRead(options: ProjectUseCaseOptions): PromiseResult<readonly number[]> {
  if (options.listeningPorts === undefined) return createResult([])
  return options.listeningPorts()
}
