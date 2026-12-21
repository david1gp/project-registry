import type { ProjectServiceSchedule } from "../project/projectServiceScheduleSchema.js"
import type { ManagedServiceContainerSpec } from "./ManagedServiceContainerSpec.js"

export type ManagedServiceUnitSpec = {
  owner: string
  project: string
  service: string
  user: string
  group: string
  homeDirectory: string
  projectsRoot: string
  workingDirectory: string
  slice: string
  pathValue: string
  /** Registry port; absent for background workers without a Caddy route. */
  port?: number
  domains: readonly string[]
  /** Absolute env file path; already validated to live inside the project dir. */
  envFile?: string
  /** Absolute executable path or a bare name resolved through the unit PATH. */
  command: string
  args: readonly string[]
  /** Rootless container service: `command`/`args` are a `podman run …` invocation. */
  container?: ManagedServiceContainerSpec
  killMode?: "control-group" | "mixed" | "process"
  timeoutStopSec?: number
  schedule?: ProjectServiceSchedule
}
