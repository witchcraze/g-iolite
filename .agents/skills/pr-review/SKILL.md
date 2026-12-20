---
name: pr-review
description: Review a witchcraze/g-iolite PR, branch diff, or commit for real defects, specification gaps, missing tests, and determinism breaks. Use when asked to review a g-iolite PR or GitHub PR URL.
---

# g-iolite PR Review

Judge from the actual code, the linked Issues and PRs, `AGENTS.md`, and `.agents/rules/`. The goal is to find what would really break, not to agree. Prefer a grounded criticism over a polite approval, and verify the harm before reporting it.

Report findings to whoever asked for the review. Post a review, comment, or approval on GitHub, or merge, only with the requester's permission ([rule 01 §1](../../rules/01-development-workflow.md#1-branches-and-commits)).

## 1. Context

1. **Checkout**: fetch the PR (`git fetch origin pull/<N>/head:pr-<N>`) and read the full diff. Use `gh api` (REST) for PR metadata, check runs, and linked Issues. Never print or store tokens.
2. **Issues and history**: read every Issue the PR closes and any Issue or PR referenced in the body or diff that sets scope or a prior decision. On a re-review, check the new commits and whether earlier findings were fixed, then skim the whole diff again.
3. **Rules**: read `AGENTS.md`, rule 01, and rule 02 when the diff touches game logic, bots, or simulation output. Read skills only if the PR changes them.
4. **Checks**: cite CI results for the head commit when available. Otherwise run only the checks the diff justifies (static checks, affected tests, the bot runs the Issue names) and list what you did not run.

## 2. What to look for

### General
- **Trace beyond the diff**: check untouched sibling paths, other callers, and every producer and consumer of a changed type or contract.
- **Verify, don't trust**: never assume the PR summary matches the code, or that untouched code already satisfies an acceptance criterion. Check each mechanism in source.
- **Break it**: try boundary values, empty and maximum inputs, ordering, retries, and failure midway.
- **Test substance over green CI**: confirm tests exercise the claimed behavior and its failure modes. Name the concrete case that is missing, not "add more tests".

### g-iolite specific
- **Determinism (highest priority).** Look for anything that can make the same seed and inputs give a different result (rule 02 §2): wall-clock reads or timers in the core, global or unseeded random, hash-map or incidental insertion-order iteration feeding state or output, concurrency or `Promise`/`async`/`await` inside the simulation step, number handling that can differ between environments (unsafe integers, un-truncated division, disallowed `Math` functions, or per-tick `BigInt` in TypeScript; floating point in Go), a shared random stream whose call order changed, unsorted output or comparator-less `sort()` used for hashes or comparisons. For each suspicion, show the path from the source of nondeterminism to a visible difference. Check that a determinism test covers the changed code. The same applies to bot decisions under `packages/bots` (and `bots/` during the Go migration; rule 02 §2 Bots), which must produce identical commands in the browser (Web Worker) and Node.js (and build for `js/wasm` while Go remains).
- **Core boundary.** The simulation core must not depend on rendering, network, storage, OS, or wall-clock code (rule 02 §1). Bots must use only the player input API, never receive the run seed, and follow the core's forbidden APIs, imports, and packages (rule 02 §1–§2). Imports between the packages in docs/architecture/0002 §2 follow its direction table.
- **Specification and acceptance.** Compare the implementation with the specification section (in `docs/design/prototype-spec.md`, as ranked by `docs/README.md`) and the simulation acceptance named in the Issue. Read the section itself, not only the Issue's summary of it. Point out each difference. Re-run or re-derive the bot numbers where you can; flag results reported without seeds or thresholds.
- **No strict upgrades.** For a new or rebalanced job, ability, or unlock, check that a test shows each option still has a situation where it wins within the same tier (or across the whole category when untiered), with no exemptions for joke/gag options, and that cross-tier changes verify progression gradient and lower-tier value via bot metrics (rule 02 §3).
- **Simple game.** Flag player-facing rules, resources, or screens that the Issue did not ask for.
- **Scope.** The PR stays within its Issues (rule 01 §3); a work PR that changes what a skill or rule requires, including removing or narrowing a check, command, or covered code, is a finding; a fact update must match what the PR added or renamed (AGENTS.md "Changing skills and rules").

### Fixes you propose
- Only for defects that can actually happen: say the input or sequence that triggers it and what goes wrong.
- Keep each fix the smallest change that removes the defect. No speculative redesigns, style preferences, or issues a formatter or linter already catches.

## 3. Output

Write concisely in the requester's language. Separate what you verified from what you suspect.

1. **Scope and verdict**: target, head commit, CI status, and verdict: **Ready to merge** or **Needs fixes before merge**.
2. **Findings** (`Critical` / `High` / `Medium` / `Low` / `Question`): `file:line`, the triggering input or sequence, the impact, and a concrete minimal fix. Omit empty levels.
3. **Specification gaps**: ambiguities that need an Issue or a human decision. Omit if none.
4. **Checks run**: CI checks cited, local commands and bot runs with seeds, and checks not run.

If the review shows that this skill or a rule caused a problem, you may mention it; proposing a change is optional (AGENTS.md "Changing skills and rules").
