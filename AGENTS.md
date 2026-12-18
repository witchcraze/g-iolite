# AGENTS.md

Root index for AI coding agents (Claude Code, Codex, Gemini, and others) and human contributors working on g-iolite, a browser-based, time-limited incremental game. The simulation core, bots, and server are written in Go, and the browser runs the core as WebAssembly. Everything except the browser runs in Docker containers defined in `compose.yaml`. See [docs/architecture/0001](docs/architecture/0001-language-and-software.md). The language may change later, so keep rules about the game itself language-neutral and put Go-specific rules in clearly marked sections.

Project principle: **the architecture and mechanisms may be complex; the game itself stays simple.** Do not add player-facing rules, resources, or screens that the Issue does not ask for.

Not every tool loads these files automatically. Before acting, read the rule modules and skills that apply to the task. Do not load unrelated ones.

## Rule modules

- **`.agents/rules/01-development-workflow.md`**: branches, Issues, PRs, labels, scope, verification, Definition of Done, dependencies. Read before any repository change.
- **`.agents/rules/02-simulation-core.md`**: module boundary of the simulation core and determinism rules. Read before touching game logic, bots, or anything that consumes simulation output.

## Skills

Skills are step-by-step procedures. `.agents/skills/` is their single source of truth; tool-specific entries (for example `.claude/skills/`) only point to it.

- **`.agents/skills/issue-create/SKILL.md`**: creating, splitting, or safely updating GitHub Issues, including native sub-issue and blocker links.
- **`.agents/skills/pr-review/SKILL.md`**: reviewing a PR, branch diff, or commit.

Use the matching skill whenever the task is one of these, even if your tool did not load it automatically.

## Improving skills and rules

Skills and rules may be improved when real work shows a problem. This is optional, not a duty: nobody is required to produce improvement proposals.

- Anyone who notices a skill or rule that was wrong, missing a step, or caused rework may propose a change, either as a `chore` Issue titled `[Chore] skills: <skill>: <problem>` (or `[Chore] rules: ...`) or directly as a PR titled `docs(skills): <skill>: <change>` (or `docs(rules): ...`). Say what happened and where.
- Never change a skill or rule inside an unrelated PR or without a PR. The only exception is the one named in [rule 02 §1](.agents/rules/02-simulation-core.md#1-module-boundary).
- A maintainer accepts or rejects the proposal. Agents never merge PRs ([rule 01 §1](.agents/rules/01-development-workflow.md#1-branches-and-commits)).
- PR titles and `git log -- .agents/skills .agents/rules` are the history of accepted changes.

When a skill and a rule disagree, the rule wins. If a tool-specific entry needs a new `description`, update it in the same PR as the skill.

## Document hierarchy

- `AGENTS.md` and `.agents/rules/*.md`: mandatory rules for agents and development (prescriptive constraints only).
- `.agents/skills/*/SKILL.md`: procedures that apply the rules; they link to rules instead of copying them.
- `README.md`: human-facing introduction.
- `CLAUDE.md`: Claude Code entry point that only imports this file.
- `docs/`: enduring architecture and game design, written in Japanese. Start at `docs/README.md`, which says which document wins on conflict. `docs/design/prototype-spec.md` is the game specification; game-behavior Issues cite its numbered sections.
- GitHub Issues, labels, and milestones: current gaps and planned work. Do not use them as a substitute for permanent design documents, and do not create status or roadmap files in the repository.
- GitHub PRs and Git history: detailed change history.
- `.github/ISSUE_TEMPLATE/` and `.github/PULL_REQUEST_TEMPLATE.md`: mandatory formats.
