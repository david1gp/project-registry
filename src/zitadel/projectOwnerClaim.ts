import { createResult, createResultErrorCode, type PromiseResult } from "#result"
import type { Actor } from "../access/Actor.js"
import type { ProjectRegistryDaemonConfig } from "../runtime/ProjectRegistryDaemonConfig.js"
import type { ZitadelHttp } from "./ZitadelHttp.js"
import { projectOwnerClaimDecision } from "./projectOwnerClaimDecision.js"
import { zitadelHttpJsonFetch } from "./zitadelHttpJsonFetch.js"

const locks = new Map<string, Promise<void>>()
const op = "projectOwnerClaim"

type ClaimResult = { projectId: string; subjectId: string; outcome: "granted" | "already-owner" }
type Config = NonNullable<ProjectRegistryDaemonConfig["ownerClaim"]>

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

async function claim(config: Config, actor: Actor, projectId: string, http: ZitadelHttp): PromiseResult<ClaimResult> {
  const subject = Object.hasOwn(config.subjects, actor.username) ? config.subjects[actor.username] : undefined
  if (!subject)
    return createResultErrorCode(op, "Caller is not mapped for project owner claims", "owner-claim.actor-unmapped")
  if (!/^\d+$/.test(projectId)) return createResultErrorCode(op, "Invalid Zitadel project ID", "request.invalid")
  const headers = { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" }
  const root = `${config.issuer.replace(/\/$/, "")}/management/v1/projects/${projectId}`
  const request = async (url: string, init: RequestInit) =>
    zitadelHttpJsonFetch(http, url, { ...init, headers }, { timeoutMs: 15_000 })
  const projectR = await request(root, { method: "GET" })
  if (!projectR.success) return createResultErrorCode(op, "Unable to read Zitadel project", "owner-claim.upstream")
  if (projectR.data.response.status === 404)
    return createResultErrorCode(op, "Project not found", "owner-claim.project-not-found")
  if (!projectR.data.response.ok)
    return createResultErrorCode(op, "Unable to read Zitadel project", "owner-claim.upstream")
  const project = record(record(projectR.data.body)?.project)
  const details = record(project?.details)
  if (
    project?.id !== projectId ||
    typeof details?.resourceOwner !== "string" ||
    typeof details.creationDate !== "string"
  ) {
    return createResultErrorCode(op, "Invalid Zitadel project response", "owner-claim.upstream")
  }
  // Check age and organization before reading project membership.
  const preliminary = projectOwnerClaimDecision({
    orgId: details.resourceOwner,
    expectedOrgId: subject.orgId,
    creationDate: details.creationDate,
    now: Date.now(),
    maxAgeMinutes: config.maxAgeMinutes,
    ownerIds: [],
    subjectId: subject.subjectId,
  })
  if (!preliminary.success) return preliminary
  const owners: string[] = []
  let offset = 0
  while (true) {
    const membersR = await request(`${root}/members/_search`, {
      method: "POST",
      body: JSON.stringify({ query: { offset: String(offset), limit: 100 } }),
    })
    if (!membersR.success || !membersR.data.response.ok)
      return createResultErrorCode(op, "Unable to list Zitadel project members", "owner-claim.upstream")
    const body = record(membersR.data.body)
    const listingDetails = record(body?.details)
    const list = body?.result ?? []
    const count = Number(listingDetails?.totalResult ?? 0)
    if (
      !listingDetails ||
      !Array.isArray(list) ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count > 100_000 ||
      offset + list.length > count
    )
      return createResultErrorCode(op, "Invalid Zitadel member listing", "owner-claim.upstream")
    for (const item of list) {
      const member = record(item)
      if (
        typeof member?.userId !== "string" ||
        !Array.isArray(member.roles) ||
        !member.roles.every((role: unknown) => typeof role === "string")
      )
        return createResultErrorCode(op, "Invalid Zitadel member listing", "owner-claim.upstream")
      if (member.roles.includes("PROJECT_OWNER")) owners.push(member.userId)
    }
    offset += list.length
    if (offset >= count) break
    if (list.length === 0) return createResultErrorCode(op, "Incomplete Zitadel member listing", "owner-claim.upstream")
  }
  const decision = projectOwnerClaimDecision({
    orgId: details.resourceOwner,
    expectedOrgId: subject.orgId,
    creationDate: details.creationDate,
    now: Date.now(),
    maxAgeMinutes: config.maxAgeMinutes,
    ownerIds: owners,
    subjectId: subject.subjectId,
  })
  if (!decision.success) return decision
  if (decision.data === "already-owner")
    return createResult({ projectId, subjectId: subject.subjectId, outcome: "already-owner" })
  const grant = await request(`${root}/members`, {
    method: "POST",
    body: JSON.stringify({ userId: subject.subjectId, roles: ["PROJECT_OWNER"] }),
  })
  if (!grant.success || !grant.data.response.ok)
    return createResultErrorCode(op, "Unable to grant Zitadel project owner", "owner-claim.upstream")
  return createResult({ projectId, subjectId: subject.subjectId, outcome: "granted" })
}

export async function projectOwnerClaim(input: {
  actor: Actor
  projectId: string
  config: ProjectRegistryDaemonConfig["ownerClaim"]
  http?: ZitadelHttp
}): PromiseResult<ClaimResult> {
  const { actor, projectId, config } = input
  const previous = locks.get(projectId) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  locks.set(projectId, tail)
  await previous
  try {
    const result = config
      ? await claim(config, actor, projectId, input.http ?? fetch)
      : createResultErrorCode(op, "Project owner claims are disabled", "owner-claim.disabled")
    console.info(
      JSON.stringify({
        event: "zitadel.project-owner.claim",
        actor: actor.username,
        projectId,
        subjectId: config?.subjects[actor.username]?.subjectId ?? null,
        outcome: result.success ? result.data.outcome : result.code,
      }),
    )
    return result
  } finally {
    release()
    if (locks.get(projectId) === tail) locks.delete(projectId)
  }
}
