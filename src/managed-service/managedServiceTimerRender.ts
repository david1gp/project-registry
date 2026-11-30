import * as a from "valibot"
import { createResult, createResultError, type Result } from "#result"
import { type ProjectServiceSchedule, projectServiceScheduleSchema } from "../project/projectServiceScheduleSchema.js"
import { managedServiceUnitMarker } from "./managedServiceUnitMarker.js"

export function managedServiceTimerRender(
  unit: string,
  schedule: ProjectServiceSchedule,
  autostart: boolean,
): Result<string> {
  const parsed = a.safeParse(projectServiceScheduleSchema, schedule)
  if (!parsed.success || !/^proj-[a-z0-9][a-z0-9-]*\.service$/.test(unit))
    return createResultError("managedServiceTimerRender", "invalid timer definition")
  return createResult(
    [
      managedServiceUnitMarker,
      `# project-registry-autostart: ${autostart}`,
      "[Unit]",
      `Description=project-registry timer for ${unit}`,
      "",
      "[Timer]",
      `OnCalendar=${parsed.output.onCalendar}`,
      ...(parsed.output.randomizedDelaySec === undefined
        ? []
        : [`RandomizedDelaySec=${parsed.output.randomizedDelaySec}`]),
      `Persistent=${parsed.output.persistent}`,
      `Unit=${unit}`,
      "",
      "[Install]",
      "WantedBy=timers.target",
      "",
    ].join("\n"),
  )
}
