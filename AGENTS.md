# AGENTS.md

Root index for AI coding agents (Claude Code, Codex, Gemini, and others) and human contributors working on g-iolite, a browser-based, time-limited incremental game written in Go.

Project principle: **the architecture and mechanisms may be complex; the game itself stays simple.** Do not add player-facing rules, resources, or screens that the Issue does not ask for.

Not every tool loads these files automatically. Before acting, read the rule modules and skills that apply to the task. Do not load unrelated ones.

## Rule modules

- **`.agents/rules/01-development-workflow.md`**: branches, Issues, PRs, labels, scope, verification, Definition of Done, dependencies. Read before any repository change.
- **`.agents/rules/02-simulation-core.md`**: package boundary of the simulation core and determinism rules. Read before touching game logic, bots, or anything that consumes simulation output.

## Skills

Skills are step-by-step procedures. `.agents/skills/` is their single source of truth; tool-specific entries (for example `.claude/skills/`) only point to it.

- **`.agents/skills/issue-create/SKILL.md`**: creating, splitting, or safely updating GitHub Issues, including native sub-issue and blocker links.
- **`.agents/skills/pr-review/SKILL.md`**: reviewing a PR, branch diff, or commit.

Use the matching skill whenever the task is one of these, even if your tool did not load it automatically.

## Improving skills and rules

Skills and rules are expected to grow from real work. The process:

1. **Notice.** While working, note where a skill or rule was wrong, missing a step, ambiguous, or caused rework (for example the same review finding appearing in several PRs). The pr-review skill reports such points under "Skill feedback".
2. **Record as an Issue.** Whoever drives the work (the agent or human who requested the task or review) files it with the [issue-create skill](.agents/skills/issue-create/SKILL.md) as a `chore` Issue titled `[Chore] skills: <skill>: <problem>` (or `[Chore] rules: ...`). The Issue holds the evidence: what happened, in which PR or Issue, and the smallest change that would have prevented it. Search first and add to an existing Issue instead of duplicating it.
3. **Do not edit in place.** Never change a skill or rule inside a feature PR, and never change one without a PR. Finish the current task by following the current version. The only exception is the one named in [rule 02 §1](.agents/rules/02-simulation-core.md#1-package-boundary).
4. **Propose separately.** Any agent or human may pick up such an Issue and open a dedicated PR titled `docs(skills): <skill>: <change>` (or `docs(rules): ...`) that closes it. State what the change may cost (extra steps, tokens). One concern per PR.
5. **Humans decide.** A maintainer accepts or rejects the proposal. Agents never merge PRs ([rule 01 §1](.agents/rules/01-development-workflow.md#1-branches-and-commits)).
6. **History.** The PR titles and `git log -- .agents/skills .agents/rules` are the record of accepted changes. Do not keep a separate changelog file.

When a skill and a rule disagree, the rule wins; propose a fix to the skill. If a tool-specific entry needs a new `description`, update it in the same PR as the skill.

## Document hierarchy

- `AGENTS.md` and `.agents/rules/*.md`: mandatory rules for agents and development (prescriptive constraints only).
- `.agents/skills/*/SKILL.md`: procedures that apply the rules; they link to rules instead of copying them.
- `README.md`: human-facing introduction.
- `CLAUDE.md`, `GEMINI.md`: tool entry points that only import this file.
- `docs/`: enduring architecture and game design. Not published yet; it will be added later. Until then, a game-behavior Issue cites the specification section named by the human who requested it, and the Issue body is the specification for review.
- GitHub Issues, labels, and milestones: current gaps and planned work. Do not use them as a substitute for permanent design documents, and do not create status or roadmap files in the repository.
- GitHub PRs and Git history: detailed change history.
- `.github/ISSUE_TEMPLATE/` and `.github/PULL_REQUEST_TEMPLATE.md`: mandatory formats.
