# AGENTS.md

Root index for AI coding agents (Claude Code, Codex, Gemini, and others) and human contributors working on g-iolite, a browser-based, time-limited incremental game. The simulation core, bots, batch runner, browser client, and future server are written in TypeScript (npm workspaces: `packages/core`, `packages/bots`, `packages/batch`, etc.; migrated from M1 Go in #41 and #58) so the browser runs the core directly in a Web Worker without WebAssembly. Everything except the browser runs in Docker containers defined in `compose.yaml`. See [docs/architecture/0001](docs/architecture/0001-language-and-software.md). Keep rules about the game itself language-neutral and put language-specific rules in clearly marked sections.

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

## Changing skills and rules

Here, rules are `AGENTS.md`, `.agents/rules/`, and the templates in `.github/ISSUE_TEMPLATE/` and `.github/PULL_REQUEST_TEMPLATE.md`; skills are `.agents/skills/` and their tool-specific entries such as `.claude/skills/`. Every agent and contributor relies on them to know what is allowed and how to do it. Their requirements (what is allowed, what MUST or MUST NOT happen) therefore change only in a PR of their own, never inside the work that wants the change, because:

- a rule change inside a work PR is easy to miss in review;
- the work would be judged by a rule it rewrote for itself;
- an agent trying to make its checks pass is tempted to loosen the rule instead of fixing the work.

Facts that a rule states about the repository (a directory list, a command, the name of a check) are not requirements: the PR that changes the fact updates them in the same PR. Such an update only records what that PR added or renamed. Removing or narrowing a check, a command, or the code a rule covers is a requirement change.

Anyone may propose a change when real work shows that a rule or skill is wrong, missing a step, or caused rework. Proposing is optional, not a duty. The process:

1. When work conflicts with a rule, or a rule is wrong or missing, do not break or edit it in that work. Finish what the rules allow and say in the work PR what waits.
2. Propose the change as a `chore` Issue titled `[Chore] rules: <problem>` (or `[Chore] skills: <skill>: <problem>`), or directly as a PR titled `docs(rules): <change>` (or `docs(skills): <skill>: <change>`). Say what happened, where, and why the change is better. Where a rule asks for an Issue first (for example rule 02 §2), open the Issue. An agent asks before creating either Issue ([rule 01 §1](.agents/rules/01-development-workflow.md#1-branches-and-commits)).
3. That PR holds only the rule or skill change and the matching updates in every place that refers to it: other rules, skills, tool-specific entries such as `.claude/skills/` (including their `description`), and templates. It changes no code.
4. A maintainer accepts or rejects it. Agents merge only with permission ([rule 01 §1](.agents/rules/01-development-workflow.md#1-branches-and-commits)).
5. Work that waits for the change says so in its Issue or PR and resumes after the change merges. When the change has an Issue, link it as a native blocker. If the change is rejected, the work continues under the current rules, or its Issue is revised.

PR titles and `git log -- AGENTS.md .agents .claude .github/ISSUE_TEMPLATE .github/PULL_REQUEST_TEMPLATE.md` are the history of accepted changes. When a skill and a rule disagree, the rule wins.

## Document hierarchy

- `AGENTS.md` and `.agents/rules/*.md`: mandatory rules for agents and development (prescriptive constraints only).
- `.agents/skills/*/SKILL.md`: procedures that apply the rules; they link to rules instead of copying them.
- `README.md`: human-facing introduction.
- `CLAUDE.md`: Claude Code entry point that only imports this file.
- `docs/`: enduring architecture and game design, written in Japanese. Start at `docs/README.md`, which says which document wins on conflict. `docs/design/prototype-spec.md` is the game specification; game-behavior Issues cite its numbered sections.
- GitHub Issues, labels, and milestones: current gaps and planned work. Do not use them as a substitute for permanent design documents, and do not create status or roadmap files in the repository.
- GitHub PRs and Git history: detailed change history.
- `.github/ISSUE_TEMPLATE/` and `.github/PULL_REQUEST_TEMPLATE.md`: mandatory formats.
