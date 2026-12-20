---
name: issue-create
description: Create, draft, split, or safely update witchcraze/g-iolite GitHub Issues, with native sub-issue and blocker links. Use when asked to file, edit, or split g-iolite Issues, or when another task needs to file one.
---

# Issue Registration, Decomposition, and Safe Updates

Use this skill whenever creating, drafting, splitting, or updating `witchcraze/g-iolite` GitHub Issues.

## Rules to read

From the repository root, read `AGENTS.md` and:

- `.agents/rules/01-development-workflow.md`: Issue format, titles, labels and sizes, scope and decomposition, de-duplication, native relationships. Authoritative.
- `.agents/rules/02-simulation-core.md` when the Issue touches game logic, bots, or simulation output: module boundary, determinism, acceptance by bots.

Read the selected `.github/ISSUE_TEMPLATE/` file. Its structure and the rules take precedence over this skill. Do not invent size rules, line limits, or dependency policies.

## 1. Establish a mergeable scope

1. Inspect the requested problem and the code needed to define it.
2. Search open Issues before drafting: `gh api -X GET search/issues -f q='repo:witchcraze/g-iolite is:issue is:open <keywords>'`. Refine an existing Issue when it covers the same problem.
3. Apply rule 01 §3. If the request is too broad, prepare concrete atomic scopes and their order. Proceed with decomposition when the requester already asked for or authorized it; ask only when boundaries, design, or added scope need a decision. Do not turn a single-Issue request into unrelated registrations.
4. Check that prerequisites actually exist. Distinguish an undecided specification (`status/needs-spec`) from a clear specification blocked by missing implementation (native blocked-by link).

## 2. Draft a self-contained Issue

Fill in the template with what a future implementer needs:

- Problem and expected observable behavior. For bugs: the seed, input log or steps, and what happens instead.
- Primary area and code targets (modules, files, symbols).
- **For game behavior:**
  - **Specification reference**: the numbered section of `docs/design/prototype-spec.md` this implements, after checking `docs/README.md` for later decisions. Link the section instead of copying it. If no section covers the behavior, the Issue is `status/needs-spec`.
  - **Simulation acceptance**: bot(s), seeds (fixed list or range and count), metric(s), and the threshold or baseline that means "pass". If the needed bot or metric does not exist yet, say so, state that determinism and unit tests stand in (rule 02 §3), and link the prerequisite Issue natively when there is one.
  - Whether the change could make an option a strict upgrade of another within the same tier (or across all options in an untiered category; rule 02 §3), and which test (and, for tiered changes, cross-tier bot progression metrics) will verify it.
- Testable acceptance criteria, scope boundaries (in / out), and why each prerequisite is needed.
- Documentation impact: which owner documents may become outdated and why. Do not prescribe prose.

For implementation findings where a minimal route is known, add a short `> [!NOTE]` **Implementation guidance** callout: the smallest corrective approach, target files or symbols, anti-patterns to avoid, and an honest rationale. Do not claim "no architectural impact" when the change alters a contract or boundary.

Keep requirements independent of who implements them. Pick the title and exactly one size label under rule 01.

## 3. Register, update, and verify

A draft-only request ends with the reviewable draft. For a create, update, or split request, use the existing authorization; do not add an extra confirmation when scope is clear. When another task needs an Issue, create it only if [rule 01 §1](../../rules/01-development-workflow.md#1-branches-and-commits) allows it without permission; otherwise present the draft and ask. If a real design or scope decision remains, present the completed proposals before asking.

Use `gh api` (REST).

1. **Temp files**: write each reviewed body to its own file created with `mktemp`, and check it is nonempty. Every fetch or transform step must succeed before its output is used in a write.
2. **Update an existing Issue**: fetch the latest body first (`gh api repos/witchcraze/g-iolite/issues/<n> --jq '{body, updated_at}'`), confirm the fetch succeeded, reconcile any edits made since you read it, inspect the final draft file, then `gh api -X PATCH repos/witchcraze/g-iolite/issues/<n> -F body=@<file>`.
3. **Create**: `gh api -X POST repos/witchcraze/g-iolite/issues -f title='...' -F body=@<file> -f 'labels[]=<label1>' -f 'labels[]=<label2>'`. Check the labels exist first (`gh api 'repos/witchcraze/g-iolite/labels?per_page=100' --jq '.[].name'`); report a missing one instead of dropping it.
4. **Native relationships** (never substitute labels or body text):
   - Sub-issue: get the child's numeric id (`gh api repos/witchcraze/g-iolite/issues/<child> --jq .id`), then `gh api -X POST repos/witchcraze/g-iolite/issues/<parent>/sub_issues -F sub_issue_id=<child_id>`.
   - Blocked by: get the blocker's numeric id (`gh api repos/witchcraze/g-iolite/issues/<blocker> --jq .id`), then `gh api -X POST repos/witchcraze/g-iolite/issues/<blocked>/dependencies/blocked_by -F issue_id=<blocker_id>`.
   - If a call fails (permissions, unsupported endpoint), report the exact error instead of dropping the link.
5. **Read back**: fetch every created or updated Issue (`gh api repos/witchcraze/g-iolite/issues/<n>`) and the `sub_issues` / `dependencies/blocked_by` endpoints, and confirm each write persisted as intended.

Report URLs, titles, sizes, and the relationships actually linked. Distinguish completed operations from prepared drafts and from failed or pending links.

Do not edit this skill during the task. If it was wrong or missing a step, AGENTS.md "Changing skills and rules" says how a change can be proposed.
