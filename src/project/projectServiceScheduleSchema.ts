import * as a from "valibot"

export const projectServiceScheduleSchema = a.strictObject({
  onCalendar: a.pipe(
    a.string(),
    a.minLength(1),
    a.maxLength(256),
    a.regex(/^[0-9A-Za-z*/:,. ~-]+$(?![\s\S])/),
    a.check((value) => value.trim().length > 0),
  ),
  randomizedDelaySec: a.optional(a.pipe(a.string(), a.regex(/^[0-9]+(?:\.[0-9]+)?(?:us|ms|s|min|h|d|w)$(?![\s\S])/))),
  persistent: a.optional(a.boolean(), true),
})

export type ProjectServiceSchedule = a.InferOutput<typeof projectServiceScheduleSchema>
