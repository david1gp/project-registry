import { createResult, createResultError, type Result } from "#result"

const unitUserPattern = /^[A-Za-z_][A-Za-z0-9_.-]*\$?$/
const unitProjectPattern = /^[a-z0-9][a-z0-9-]*$/
const unitServicePattern = /^[a-z0-9][a-z0-9-]*$/

export function devUnitName(options: {
  user: string
  project: string
  serviceId?: string
  instance?: string
}): Result<string> {
  const op = "devUnitName"
  if (typeof options !== "object" || options === null) return createResultError(op, "dev unit options are required")
  if (typeof options.user !== "string" || !unitUserPattern.test(options.user)) {
    return createResultError(op, "dev unit user is invalid")
  }
  if (typeof options.project !== "string" || !unitProjectPattern.test(options.project)) {
    return createResultError(op, "dev unit project is invalid")
  }
  if (options.serviceId !== undefined) {
    if (typeof options.serviceId !== "string" || !unitServicePattern.test(options.serviceId)) {
      return createResultError(op, "dev unit service is invalid")
    }
  }
  if (options.instance !== undefined && !/^(main|wt[0-9a-f]{8})$/.test(options.instance)) {
    return createResultError(op, "dev unit instance is invalid")
  }
  const service = options.serviceId === undefined ? "" : `--${options.serviceId}`
  const suffix = options.instance === undefined || options.instance === "main" ? "" : `.${options.instance}`
  const unit = `dev-${options.user}-${options.project}${service}${suffix}.service`
  if (Buffer.byteLength(unit) > 255) return createResultError(op, "dev unit name is too long")
  return createResult(unit)
}
