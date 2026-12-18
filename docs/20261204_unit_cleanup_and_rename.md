# Legacy unit cleanup + drop `proj-` prefix

## Goal

1. Projects in `/projects` show only registry-managed services; every legacy unit reference (`units[]`, `service.*` labels, `systemdManager`) is removed from registry records of all owners (david, shared, leo, andres, mit, musa, tim, projects).
2. Afterwards, managed units are named `<project>-<service-id>.service` / `.timer` (no `proj-` prefix), so names start with the project folder name.

## Decisions

- Access: root / per-user shells via `/servers/dev-servers` (no secrets in docs or logs).
- Registry: every legacy reference is removed via the canonical API (`PATCH /api/v1/users/<owner>/projects/<name>` with `services:[{id, units: []}]` + `expectedRevision`; `service.*` labels removed). Services with no route (domains/port) and no managed config are deleted entirely; if it is the last service of a project, only patch.
- Unit files not installed: nothing to do besides the reference.
- Inactive installed legacy units: stop+disable+delete, EXCEPT services triggered by david's `tg-timer` timers (`multisub_import_review`, `intersolaris_weekly_deploy`, `seo_*`): those belong to the separate `~/.config/timers` system and stay; only the registry reference goes.
- Active legacy units (leo `archive-convex-preview-data-volume`, system `coding-configurator`, `coding-configurator-applier`, musa `services.service`): stop+disable+delete only when a managed `proj-*` service already covers the same app/command and nothing depends on it (`Requires=`/`After=`); otherwise drop only the reference and report.
- Managed services keep routes/config; only legacy fields are stripped.
- Rename is NOT done inside daemon reconcile. The daemon only generates new names; if a marked legacy `proj-*` unit exists for a service, reconcile leaves the legacy unit untouched and "prepares" the new one: writes the new-name unit file(s) (marked) + daemon-reload, but never starts/enables them (reports "pending rename"); `svc start|restart` refuses for such services. Marked legacy files whose service no longer exists in the registry are stale and removed as today.
- The cutover is a one-time, operator-run, resumable root script `ops/unit-rename-migrate.ts` in project-registry:
  - `--dry-run` (default) prints the plan; `--apply [--only <unit>]` executes.
  - Phase A: snapshot every legacy pair's enabled/active state (service + timer) into a persisted state file `/var/lib/project-registry/unit-rename-state.json` once; resume never re-snapshots.
  - Phase B: no rendering in the script — it pairs each marked legacy file with the daemon-prepared new-name file (same project/service per marker/description); pairs without a prepared file are reported and skipped. One `daemon-reload` before Phase C.
  - Phase C per pair, sequential: stop old (verify inactive) → copy timer stamp → start new only if old was active → readiness (service with registry port: wait until the port listens, timeout 60s; others: `is-active`; timers: `is-active` + NextElapse set) → enable new only if old was enabled → record `done` in state file. On failure: stop new (verify), restart old if it was active, record `failed`, continue with next pair.
  - Phase D: disable + delete old files of `done` pairs, one `daemon-reload`, reset-failed.
- Consumers resolve legacy-first: use `proj-<x>` while its unit file exists, else `<x>` (prepared new files must never be picked while legacy exists).
- Readiness = new unit `is-active` == active AND (port known: the listener's PID is in the new unit's cgroup) AND stays active for 5s; units without a registry port (e.g. TTS services on fixed ports) use is-active + 5s stability.
- On success in Phase C: enable new (iff legacy was enabled) and immediately disable legacy, so both are never boot-enabled. Phase D revalidates (legacy inactive+disabled, new state matches snapshot) before deleting legacy files.
- Known, accepted: after migration, daemon startup reconcile applies `autostart` to managed units exactly as it did for `proj-*` units before (pre-existing behavior, not changed here).
- Brief restart per service is acceptable.
- Deploy order: consumers accept both names first (services UI, site-crawler control gate + sudoers), then project-registry deploy (reconcile runs on daemon start), then consumers drop old names.
- Ownership of a unit stays identified by the `# managed-by: project-registry` marker; never touch unmarked files.

## Phase 1 – Legacy cleanup

Inventory: `/tmp/david/legacy-inventory.md` (per owner/project/service/unit with state).

Tasks:

1. Remove legacy references in all owners' registry records (API, root/owner access).
2. Stop/disable/delete legacy unit files per the rules above (system + user scopes).
3. Verify services UI shows only managed units for sampled projects.

## Phase 2 – Rename `proj-<p>-<s>` → `<p>-<s>`

Known touch points (project-registry):

- `src/managed-service/managedServiceUnitName.ts:3-6` generator
- `src/managed-service/managedServiceReconcile.ts:18,67` discovery regex (must match old `proj-*` and new names; ownership via marker), stale cleanup 193-218
- `src/managed-service/managedServiceSelect.ts:17` project conflict detection by prefix
- `src/managed-service/managedServiceTimerRender.ts:12` timer target validation
- `src/project/projectServiceManagedSchema.ts:11`, `src/cli/projectRegistryCliHelp.ts:105`, `README.md`, docs
- `src/dev/devUnitNameMatch*`, `src/dev/devLeaseReconcile*` – dev lease cleanup must never match managed units under new names
- Tests: `managedServiceReconcile.test.ts`, `managedServicesCreate.test.ts`, `managedServiceUnitRender.test.ts`

Elsewhere: `/projects/services` (verify managed/legacy classification, tests using `proj-services-preview.service`), literal `proj-*` names in `/projects/google-maps-scraper/ops/*.service`, `/projects/coachingcompany/docs/20261130_shared-project-services.md`.

Tasks:
6. Implement rename + collision guard + "pending rename" reconcile behavior + `ops/unit-rename-migrate.ts`.
7. Update consumers to accept both names (services UI, site-crawler gate + sudoers, dev-servers tools); merge + deploy them first.
8. Deploy daemon (no unit changes happen), run migration dry-run, apply on one low-risk unit, then all; verify every previously active unit is active under the new name, enabled state preserved, no `proj-*` remain.
9. Remove legacy-name fallbacks from consumers; update docs (google-maps-scraper ops, coachingcompany guide).

## Status

- Phase 1: done and verified in services UI. Backups in `~david`/`~leo/legacy-units-backup-20261204/`; kept live (unreferenced now): system `coding-configurator(-applier)`, musa `services.service`, david tg-timer jobs. Leftover harmless `systemdManager` on 3 services (API can't unset).
- Phase 2: task 6 merged to main (c07819a; reviews _1.._4 addressed). Task 7 live (consumers legacy-first: services 68ad84a, site-crawler b99fb84 + sudoers, dev-servers ec9949b). Task 8 done: all 77 units (72 groups) migrated, states match baseline, no `proj-*` files left, daemon restart stable. Note: shared/site-crawler `default` was set to autostart=false and stopped/disabled at 09:56 by another david session (not part of this work). Task 9 done (services 4801330 deployed, site-crawler 86f81ea + sudoers new names only, dev-servers 71af95db, google-maps-scraper 66ebcca, coachingcompany d58c804); services UI verified in browser.
