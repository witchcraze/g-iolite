---
name: Development Workflow
description: Rules for branches, Issues, PRs, labels, scope, verification, Definition of Done and dependencies.
---

# Development Workflow

## 1. Branches and commits
- `main` is the only integration branch. Feature branches are short-lived and named `<type>/<issue-number>-<short-desc>` (`feat/`, `fix/`, `chore/`, `docs/`, `refactor/`, `test/`).
- Before branching, keep the working tree clean (never a blind `reset --hard`) and update from `origin/main` with `--ff-only`.
- PR titles follow Conventional Commits. PRs are squash-merged by a maintainer.
- Agents MUST NOT merge PRs, push to `main`, or rewrite history on a branch they did not create.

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
- Defects found during the work are filed as their own Issues first. A PR MAY close them too when they touch the same code and their specification is resolved; it closes each with its own `Closes #<n>` and says why they were combined. Never combine `status/needs-spec` Issues.
- Skill and rule changes are always separate PRs ([AGENTS.md](../../AGENTS.md#improving-skills-and-rules)), except the single edit allowed by [rule 02 §1](02-simulation-core.md#1-module-boundary).

## 4. Verification
- Write or update tests with the code. Run focused tests while iterating, then the affected modules; do not run the full suite on every edit.
- Before opening a PR: the formatter, static checks, and affected tests pass locally. The concrete commands are added here once the language is decided (#2). Report exactly which commands you ran; never present local runs as CI results.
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
Before adding a dependency or asset, state why it is needed, confirm the standard library and existing dependencies are insufficient, and record its license and provenance in the PR.

## 7. Working practice
- Reuse existing code and patterns before writing new logic.
- When implementation reveals a significant design question, stop and open a decision Issue (`status/needs-spec`) instead of redesigning speculatively.
- Optimize for tested, reviewable, mergeable work, not generated volume.
