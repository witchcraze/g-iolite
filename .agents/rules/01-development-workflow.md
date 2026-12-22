---
name: Development Workflow
description: Rules for branches, Issues, PRs, labels, scope, verification, Definition of Done and dependencies.
---

# Development Workflow

## 1. Branches and commits
- `main` is the only integration branch. Feature branches are short-lived and named `<type>/<issue-number>-<short-desc>` (`feat/`, `fix/`, `chore/`, `docs/`, `refactor/`, `test/`). A rule or skill PR without an Issue uses `docs/rules-<short-desc>` or `docs/skills-<short-desc>` ([AGENTS.md](../../AGENTS.md#changing-skills-and-rules)).
- Before branching, keep the working tree clean (never a blind `reset --hard`) and update from `origin/main` with `--ff-only`.
- PR titles follow Conventional Commits. PRs are squash-merged.
- Agents MUST NOT push to `main` or rewrite history on a branch they did not create.
- Agents MUST NOT merge PRs, create Issues, or post comments or reviews on GitHub without permission from the person who asked for the work. Two things need no permission:
  - Issues the requested work itself needs: its own Issue, splitting it, or a prerequisite it must wait on. A rule or skill change proposal, or a defect the work does not need, is not one of these.
  - Opening or updating a PR for the requested work.

## 2. Issues
- Substantial work MUST have an Issue. Create, split, or update Issues with the [issue-create skill](../skills/issue-create/SKILL.md).
- Issues use the templates in `.github/ISSUE_TEMPLATE/`; every checkbox is honestly verified.
- Titles: `[<Type>] <Area>: <specific action or target>`. Vague titles are banned.
- Bodies describe the work independently of who or what will implement it. Execution recommendations (which agent or model to use) do not belong in Issue bodies.
- Before creating an Issue, search open Issues by area and entity keywords; refine an existing Issue instead of duplicating it.
- A game-behavior Issue MUST name the specification section it implements and state its acceptance as bot results (bot, seeds, metric, threshold). Until the bot needed for a metric exists, the Issue states that determinism and unit tests stand in for it. See [rule 02 §3](02-simulation-core.md#3-verification-by-bots).

### Labels
- Type, exactly one: `feature` (behavior visible to players or agents: game, bots, screens, API), `bug`, `chore` (architecture decisions, tooling, CI, refactoring, documentation, skills and rules).
- Size, exactly one, revisable as investigation clarifies (explain material changes):
  - `size/small`: localized work on established contracts and patterns;
  - `size/medium`: investigation, implementation, and verification across several cases with a clear target;
  - `size/large`: substantial design uncertainty or broad impact; consider splitting first.
- `status/needs-spec`: the specification or design is unresolved; implementation waits.
- Ordering dependencies and parent/child relationships use GitHub's native blocked-by and sub-issue links, never labels or lists in the body. Bodies explain why a prerequisite is needed, not its progress.
- If a label does not exist in the repository, report it instead of silently dropping it.

## 3. Scope: 1 Issue = 1 PR = 1 mergeable unit
- An Issue is one reviewable, independently verifiable objective. Do not bundle unrelated objectives.
- Split when objectives are independent, impact is broad, or a prerequisite is separable.
- Defects found during the work get their own Issues; §1 says when to ask first. A PR MAY close them too when they touch the same code and their specification is resolved; it closes each with its own `Closes #<n>` and says why they were combined. Never combine `status/needs-spec` Issues.
- Skill and rule changes are always separate PRs, following [AGENTS.md "Changing skills and rules"](../../AGENTS.md#changing-skills-and-rules). A work PR never changes what a skill or rule requires; it only updates facts it changes, such as a directory list or a command.
- A work Issue's acceptance criteria never include a change to what a rule or skill requires. If the work needs one, propose a `[Chore] rules:` (or `skills:`) Issue (asking first, §1) and link it as a native blocker.

## 4. Verification
- Write or update tests with the code. Run focused tests while iterating, then the affected modules; do not run the full suite on every edit.
- Before opening a PR: the formatter, static checks, and affected tests pass locally. Report exactly which commands you ran; never present local runs as CI results.
- Everything runs in containers defined in `compose.yaml` ([docs/architecture/0001](../../docs/architecture/0001-language-and-software.md)). Do not require tools on the host other than Docker with the Compose plugin; only the browser runs on the host. A new tool or service is added to `compose.yaml` with an official image pinned to a release line matching its upstream support lifecycle and breaking-change risk (for example, major version with explicit OS variant for `node:26-bookworm-slim` or major version for `valkey/valkey:9`; minor/LTS series for `mariadb:12.3`), never `latest`, `lts`, `stable`, or another unversioned moving tag.
- On Linux, write your user and group ids to `.env` once (`printf 'UID=%s\nGID=%s\n' "$(id -u)" "$(id -g)" > .env`; if `.env` exists, add the two lines instead) so the containers write files as you. CI does the same.
- TypeScript / Node.js commands, run through the `node` service:
  - Dependencies: `docker compose run --rm node npm ci` (after lockfile changes or on a fresh checkout).
  - Format: `docker compose run --rm node npm run format:check` passes. Fix with `docker compose run --rm node npm run format`.
  - Static checks: `docker compose run --rm node npm run lint` passes (includes rule 02 §1–§2 import boundary and determinism checks for `packages/core` and `packages/bots`).
  - Typecheck: `docker compose run --rm node npm run typecheck` passes (builds all workspace packages and typechecks their test suites).
  - Tests: `docker compose run --rm node npm test` passes (runs `tsc -b && vitest run`, including conformance tests against `testdata/conformance/*.json`). For focused iteration, run `docker compose run --rm node npx vitest run <test-file>`.
  - Browser tests: `docker compose run --rm e2e` (builds the web client, then runs Playwright on it through the `e2e` service). After that, `docker compose run --rm e2e npm run test:e2e -w @g-iolite/server` runs one of the setups and the login tests on `packages/server`.
  - Database tests: `docker compose run --rm db-test` (runs `packages/server/test/**/*.db.ts` on a throwaway MariaDB and Valkey; `npm test` does not include them).
  - Other linters or browser checks (such as Playwright) are added here when the repository adopts them; do not require tools the repository does not pin.
- If you cannot run containers in your environment, say so in the PR and list what you ran instead; CI runs the same commands in the same containers.
- Game-behavior changes also report the bot runs required by the Issue: bot, seeds, metric values, and the threshold they were compared with.
- Documentation-only changes: check every changed claim and link against its source.
- Before committing, re-read every Issue the PR closes and verify each acceptance criterion against code, tests, and bot output.

## 5. Definition of Done
- Every acceptance criterion of every closed Issue is met and re-checked.
- Behavior is covered by tests; simulation changes satisfy [rule 02](02-simulation-core.md).
- CI passes on the PR head (once CI exists).
- No unrelated changes; unused or superseded definitions are removed.
- The PR template is filled in honestly.

## 6. Dependencies and licenses
Before adding a dependency or asset, state why it is needed, confirm the standard library and existing dependencies are insufficient, and record its license and provenance in the PR. Prefer well-established, de facto standard libraries and keep dependencies on their latest stable versions on a best-effort basis (with lockfiles committed).

- Dependencies compiled or bundled into our code (npm packages shipped to the browser or used by our server and tools) MUST be under MIT, BSD, Apache-2.0, ISC, or MPL-2.0. MPL-2.0 files are used unchanged, or changed files stay MPL-2.0.
- Do not add dependencies under GPL, LGPL, AGPL, SSPL, BSL, RSAL, or other source-available or non-commercial licenses to our code. Servers under such licenses (for example MariaDB, GPL-2.0) are acceptable only as separate containers reached over the network, using the official upstream images.
- The software already chosen, with versions and reasons, is in [docs/architecture/0001](../../docs/architecture/0001-language-and-software.md). Adding a server, database, or framework not listed there needs a `chore` decision Issue first.

## 7. Working practice
- Reuse existing code and patterns before writing new logic.
- When implementation reveals a significant design question, stop and open a decision Issue (`status/needs-spec`) instead of redesigning speculatively.
- Optimize for tested, reviewable, mergeable work, not generated volume.
