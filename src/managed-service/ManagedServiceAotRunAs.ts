/**
 * The identity AOT compiles run as: the managed service user, so the `.aot`
 * file and its stamp are written by the same user that runs the service.
 * Undefined means run as the daemon's own user (non-root daemons, tests).
 */
export type ManagedServiceAotRunAs = {
  user: string
  group: string
  homeDirectory: string
  pathValue: string
}
