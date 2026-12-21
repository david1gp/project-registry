/** One line of `project-registry aot rebuild`: `ok` compiled and restarted, `skipped` already fresh, `failed` with the reason. */
export type ManagedServiceAotRebuildResult = {
  project: string
  service: string
  status: "ok" | "skipped" | "failed"
  detail: string
}
