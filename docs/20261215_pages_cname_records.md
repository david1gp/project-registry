# Managed Cloudflare Pages CNAME records

## Goal

project-registry becomes the only writer of Cloudflare Pages custom-domain DNS records (CNAME `<host>` → `<pages-project>.pages.dev`).
project-creator stops writing Cloudflare DNS directly and requests these records from project-registry.
First consumer: `freewebkatalog.contentoren.de` (+ `www.` per `www-redirect` feature), created by layered user `tim` and recorded under registry owner `shared`.

## Context

- Today project-registry only writes A/AAAA records and protects external hostnames and `*.pages.dev` targets (zone-guard).
- project-creator writes Pages DNS directly (`/adaptive/project-creator/src/projectCreatorCliCloudflarePagesDnsRecord.ts`), violating the single-writer rule in `/servers/dev-servers/AGENTS.md`.
- Layered users talk to project-registry through per-user sockets (`/run/project-registry/<user>.sock`); projects under `/projects` are owned by `shared`.
- project-creator `--deploy-existing` (8811c1cc) deploys Pages without domains/DNS; domain binding + DNS are the missing step.

## Decisions

- Desired state is persisted explicitly per project: a list of managed Pages domains `{ hostname, pagesProject, purpose: primary | www-redirect }` stored with the project record. No implicit inference from Cloudflare state.
- Authorization: a caller may manage Pages domains of a project only if it may already modify that project (same ownership/permission check used for other project mutations; `shared` projects follow existing shared rules).
- Allowed targets: only `<pagesProject>.pages.dev` (validated name). Hostname must be inside a zone project-registry already manages.
- Reconcile: create/update the CNAME (proxied as today's direct writer does); refuse if a conflicting record exists that is not registry-managed (report conflict, never overwrite). Track ownership of the record so later removal deletes only registry-managed records.
- Existing zone-guard protections for other external hostnames stay unchanged.
- Lifecycle: removing the domain from desired state (or deleting the project) deletes the managed CNAME.
- Existing domains created by the old direct writer are adopted only explicitly (`adopt` when record already matches desired target) — no mass migration in this change.

## Approach / Tasks

1. **project-registry: data model + reconcile** — add managed Pages domain desired state to the project record, Cloudflare CNAME reconcile with conflict detection and managed-record tracking, deletion on removal; focused unit tests (mock Cloudflare client).
2. **project-registry: API + CLI** — socket API + CLI commands to add/remove/list/adopt Pages domains for a project (`project-registry project pages-domain add|remove|list ...`, exact naming per existing CLI conventions), authorization per Decisions; tests; deploy via documented process.
3. **project-creator: use registry** — replace the direct Cloudflare DNS write with a registry request (Pages custom-domain binding on the Cloudflare Pages side stays in project-creator); `--deploy-existing` gets an opt-in to also bind domains + request DNS (or a separate `--bind-domains-existing`); tests; redeploy system CLI (`bun run wonder1:adaptive-cli --action apply` in /servers/dev-servers).
4. **Apply for freewebkatalog** — as tim: bind/request `freewebkatalog.contentoren.de` + `www.` via the new path; verify both resolve and production returns 200 (www redirects per feature).

## Status

- [x] 1 data model + reconcile — explicit Pages desired state, tracked CNAME reconciliation, queued explicit adoption, lifecycle cleanup, and zone-guard recognition.

## Current context

- Task 2 entry points: persist `pagesDomains`, DNS hooks `projectCreateAfterPersistence` / `projectEditAfterPersistence` / `projectDeleteAfterPersistence`; adopt via `projectPagesDomainAdopt(project, hostname)` on the DNS queue (queued; conflicts surface in DNS queue status).

- www-redirect is a separate Pages project `<name>-www-redirect` (e.g. `freewebkatalog-www-redirect`); www CNAME targets `<name>-www-redirect.pages.dev`.
- zone-guard currently flags proxied CNAMEs in guarded zones as violations: registry-managed Pages CNAMEs must be recognized as allowed.
- [x] 2 API + CLI (269cd24, deployed): `project-registry project pages-domain list|add|remove|adopt <project> [<hostname>] [--pages-project <p>] [--purpose primary|www-redirect] [--owner <o>]`; outcome via `project-registry --json status`
- [x] 3 project-creator — registry-backed Pages DNS and opt-in recovery deployed (e6684556); recovery prompt distributed.
- [ ] 4 freewebkatalog — both CNAMEs registry-managed, redirect project deployed and bound; apex returns 200, but www Pages validation remains pending and HTTPS does not yet complete its TLS handshake.
