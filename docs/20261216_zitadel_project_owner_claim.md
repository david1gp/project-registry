# Zitadel project-owner claim + freewebkatalog access

## Goal

1. Non-admin contentoren users (tim, mit) can run `project-creator` / `/project-create-web` end to end, including the Assets login, without holding `ORG_OWNER`.
2. moses and musa get `ORG_OWNER` in their **own** orgs only, so their project-creator identities can finish setup themselves.
3. mit, tim, andres, leo, david get full access to the existing project `freewebkatalog`.

## Background (verified)

- `project-creator` creates the Zitadel project as the per-user machine `project-creator-<user>` (roles `ORG_PROJECT_CREATOR`, `ORG_USER_MANAGER`). Zitadel no longer makes the creator `PROJECT_OWNER` (upstream `0ea42f1dd`). The follow-up member call (`/adaptive/project-creator/src/projectCreatorCliZitadelProjectMemberAdd.ts`) and the Assets credential steps (`assetsServiceCredentialAdapterCreate.ts`: `AddProjectRole`, `AddUserGrant`) fail with 403.
- At org level only `ORG_OWNER` grants `project.role.write` / `project.member.write`. We do not give that to tim or mit.
- Grant API: `zitadel-cli internal-permissions administrators create --request-json '{"userId":…,"resource":{"projectId":…},"roles":["PROJECT_OWNER"]}'` (or `resource.organizationId` + `ORG_OWNER`).
- project-registry daemon (`/adaptive/project-registry`) identifies callers by per-user Unix socket (`/run/project-registry`); its env is `/etc/project-registry/project-registryd.env` (root 0600), sourced from dev-servers `wonder1/caddy/project-registry/`. Deploy: `ops/deploy.sh` (`wonder1:registry:install`).

## Decisions

- **Helper lives in project-registry** as a new privileged operation: `project-registry zitadel project-owner claim <zitadelProjectId>` (CLI + socket API; exact command name may follow existing CLI conventions).
- **Caller mapping** is explicit config in the daemon env: Linux user → `{orgId, subjectId}` of that user's `project-creator-<user>` machine. Initially: tim, mit (org contentoren `380716752838852623`; tim subject `404076601391710227`, mit subject `404076861690216467`). Unmapped users are rejected.
- **Safety checks before granting** (all must pass; reject otherwise):
  - project belongs to the mapped org;
  - project was created recently (`creationDate` within a configurable window, default 30 min);
  - project has no `PROJECT_OWNER` yet, other than the caller's own subject (then the call is an idempotent success);
  - only `PROJECT_OWNER` on that one project is granted, only to the mapped subject.
  - Every grant/rejection is logged (actor, project id, subject, outcome).
- **Daemon credential:** a dedicated Zitadel machine `project-registry-owner-claim` with `ORG_OWNER` in contentoren, provisioned by a committed script in `/servers/contentoren-server/zitadel/scripts/`. Its PAT lives only in the root-only daemon env (tracked in dev-servers per repo policy). The existing read-only registry token stays unchanged.
- **project-creator** calls the claim via `project-registry` when the member call returns 403 (before the Assets credential step), then continues. It surfaces the real Zitadel error code instead of the generic message.
- **moses / musa:** grant `ORG_OWNER` in their own org to their `project-creator-<user>` machine (musa: subject `404076879457288211` in covux-design `393760628730232836`; moses: create `project-creator-moses` in `moses.consulting` `404076107990564883`). The moses human user stays in contentoren (Zitadel cannot move users).
- **freewebkatalog access** (Zitadel project `404076735911428115`, org contentoren):
  - Seed `PROJECT_OWNER` manually (admin profile) for `project-creator-tim`, `project-creator-mit`, and human `tim.krohn`. leo, david, andres are already `ORG_OWNER` in contentoren.
  - Finish the Assets login as tim's project-creator identity, then give every one of the five users the Assets `admin` role on the project via the identities the Assets service actually authorizes (humans and/or `assets-<user>` machines).
  - Forgejo `contentoren/freewebkatalog`: write access for `tim.krohn`, `andres`, `yinyanlion` (leo), `david`. mit has no Forgejo user; that is reported, not created.
  - Filesystem (`projects` group ACL) and project-registry (`shared:projects`) already cover all five: verify only.
- No broad grants to tim or mit, no instance roles to any user.

## Tasks

1. **Claim credential:** contentoren-server script that ensures machine `project-registry-owner-claim` (ORG_OWNER contentoren) + PAT; wire PAT and caller mapping into the project-registry daemon env source in dev-servers. Status: done
2. **project-registry claim operation:** CLI + socket API + checks + audit log + focused tests; deploy; verify with a throwaway project created by `project-creator-tim`'s token (then delete it). Status: done
3. **project-creator integration:** call claim on 403, surface real error codes, focused tests, system-wide install. Status: done
4. **freewebkatalog access:** Zitadel owner seeds, Assets login for freewebkatalog (`assets doctor` passes), Assets admin for all five, Forgejo write access, verify filesystem + registry. Status: done
5. **moses / musa / mit identities:** ORG_OWNER in own orgs, create `project-creator-moses`, install credentials for mit, musa, moses on their accounts and verify. Status: done
6. **End verification:** as tim, create the Assets login on a fresh throwaway project through `project-creator` (claim path), then clean up. Status: done (claim granted; Assets doctor passed; throwaway resources removed).

## Testing

Focused tests for changed files only (`bun --conditions=browser test <file>` in project-registry, `bun test <file>` elsewhere) plus `bun run typecheck`. No full suites, no e2e, except task 6.
