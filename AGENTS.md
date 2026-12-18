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

1. **Notice.** While working, note where a skill or rule was wrong, missing a step, ambiguous, or caused rework (for example the same review finding appearing in several PRs).
2. **Do not edit in place.** Never change a skill or rule inside a feature PR, and never change one without a PR. Finish the current task by following the current version.
3. **Propose separately.** Open a dedicated PR titled `docs(skills): <skill>: <change>` (or `docs(rules): ...`). The body states the evidence (links to the PRs or Issues where the problem appeared and what happened), the smallest change that would have prevented it, and what it may cost (extra steps, tokens). One concern per PR.
4. **Humans decide.** A maintainer accepts or rejects the proposal. Agents do not merge their own skill or rule changes.
5. **Record.** An accepted skill change adds one line to `.agents/skills/CHANGELOG.md` in the same PR. Rule changes are recorded by Git history alone.

When a skill and a rule disagree, the rule wins; propose a fix to the skill. If a tool-specific entry needs a new `description`, update it in the same PR as the skill.

## Document hierarchy

- `AGENTS.md` and `.agents/rules/*.md`: mandatory rules for agents and development (prescriptive constraints only).
- `.agents/skills/*/SKILL.md`: procedures that apply the rules; they link to rules instead of copying them.
- `README.md`: human-facing introduction.
- `docs/`: enduring architecture and game design. Not published yet; it will be added later. Until then, a game-behavior Issue cites the specification section named by the human who requested it.
- GitHub Issues, labels, and milestones: current gaps and planned work. Do not use them as a substitute for permanent design documents, and do not create status or roadmap files in the repository.
- GitHub PRs and Git history: detailed change history.
- `.github/ISSUE_TEMPLATE/` and `.github/PULL_REQUEST_TEMPLATE.md`: mandatory formats.
