# Dev servers per git worktree

Status: done

Known accepted limits: a legacy record keeps no directory if its project exists in several allowed roots; two main checkouts of one project in different roots share the `main` identity (second is rejected).

## Goal

Let several agents of the same user run `project-registry dev up <project>` at the same time, one dev server per git checkout (main checkout or any git worktree of the project). Today a lease is keyed by user + project (+ service), so a second agent gets `dev project <user>/<project> already runs ...; run dev down first`, and the unit name `dev-<user>-<project>[--<service>]` collides.

## Decisions

- **Instance = checkout directory.** A lease is identified by user + project + service + checkout directory (realpath of the git toplevel).
- **Directory selection:** the CLI sends its cwd by default; `--dir <path>` overrides it. The daemon resolves the git toplevel of that path.
  - If the implicit cwd is not inside a readable checkout of the project (or no dir is sent, e.g. old clients), fall back to the registered dev root `<root>/<project>` (main checkout). `--root` selects that fallback. An invalid or inaccessible explicit `--dir` produces an error.
- **Accepted worktrees:** a directory is accepted when its git metadata resolves to the `.git` dir of the project's main checkout in a dev root allowed for that user (`PROJECT_REGISTRY_DEV_ROOTS`). The daemon validates metadata and worktree backlinks directly without running git. Worktrees may live anywhere (e.g. `mktemp -d` under `/tmp`). No new root registration needed. Reject otherwise with a clear error naming the expected repository. The requesting user must be able to read the directory (unit runs as that user, as today).
- **Same directory twice:** `dev up` from the same checkout returns the existing live lease (unchanged hard-TTL semantics). Different service in the same checkout still conflicts as today.
- **Unit name:** main checkout keeps `dev-<user>-<project>[--<service>].service` (backward compatible). Other worktrees append `.wt<hash8>` where hash8 = first 8 hex chars of sha256(realpath). Must stay within systemd unit-name limits and keep matching the existing orphan sweep pattern (`dev-*` registry-named units) with the orphan sweep additionally checking transient-unit ownership so similarly named preview units are protected.
- **Instance env:** the unit gets `PROJECT_REGISTRY_DEV_INSTANCE` (`main` or `wt<hash8>`) so apps with absolute data paths can namespace them. No app changes in this task.
- **`dev down <project>`:** stops the lease of the cwd checkout (or `--dir`); if that checkout has none and exactly one lease of the user for that project exists, stop that one; if several exist, error listing them. `--all` stops all of the user's leases for that project.
- **`dev ls`:** adds a `DIR` column (checkout path) and shows the instance.
- **Per-user cap:** at most `PROJECT_REGISTRY_DEV_MAX_LEASES_PER_USER` (default 8) live leases per user; error tells to `dev down` one. Port pool limits remain.
- **Tracking JSON:** add `directory` + `instance` to lease records; records without them load as `main` with the resolved root directory (backward compatible).
- Hard TTL (4h default, `--ttl` up to 24h), localhost-only `DEV_URL`, cleanup on expiry/down: unchanged.

## Approach

Code lives in `/adaptive/project-registry/src/dev/` (see `devLeaseUpUseCase.ts`, `devLeaseDownUseCase.ts`, `devRootDirectoryResolve.ts`, `devUnitName.ts`, `devLeaseReconcile.ts`, `devLeaseTrackingCreate.ts`) and CLI parsing in `src/cli/projectRegistryCliArgumentsParse.ts` / `ProjectRegistryCliInvocation.ts`. Follow the repo's code style (one export per file, Result instead of throws). Use existing dependencies only.

## Tasks

1. Lease identity + directory resolution + unit naming + tracking compatibility (daemon side) with unit tests.
2. CLI: send cwd, `--dir`, `dev down --all`, `dev ls` DIR column, per-user cap; tests.
3. Docs: README dev section, `docs/20261117_preview_dev_split.md`; `/projects/AGENTS.md` dev line "one dev server per checkout/worktree".
4. Full tests + typecheck + review; commit, merge to main, `bun run deploy`; live check: two worktrees of one project run concurrently, `dev ls`, `dev down` per worktree, main-checkout lease unchanged, previews unaffected.
