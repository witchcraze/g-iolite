import { readFileSync } from "node:fs";
import { checkContent, defaultContent, strictUpgrades } from "@g-iolite/core/content";
import { describe, expect, it } from "vitest";
import {
  checkPresentation,
  contentPresentation,
  enemyPresentation,
  jobPresentation,
  type PresentationSet,
} from "../src/contentPresentation.js";
import { abilityLabel, apexKindLabel, jobLabel, nodeLabel } from "../src/labels.js";
import { attackStyle } from "../src/combat.js";
import type { JobPresentation } from "../src/presentationRows.js";
import { EXTRA_JOB, extraRows } from "./fixtures/extraContentRows.js";

describe("content presentation completeness (#42)", () => {
  const content = defaultContent();

  it("has one valid presentation per content ID, and actual CSS icons", () => {
    expect(checkPresentation(content, contentPresentation)).toEqual([]);
    const css = readFileSync(new URL("../src/icons.css", import.meta.url), "utf8");
    for (const row of [...contentPresentation.jobs, ...contentPresentation.nodes]) {
      expect(css).toContain(`.icon-${row.icon} {`);
    }
  });

  it("detects missing, duplicate and orphan rows in every table", () => {
    for (const [key, name] of [
      ["jobs", "job"],
      ["abilities", "ability"],
      ["nodes", "node"],
      ["enemies", "enemy"],
    ] as const) {
      const rows = contentPresentation[key];
      const first = rows[0]!;
      const [a, b, c] = ["missing", "duplicate", "orphan"].map((change) => {
        const edited =
          change === "missing"
            ? rows.slice(1)
            : change === "duplicate"
              ? [...rows, first]
              : [...rows, { ...first, id: "orphan" }];
        return checkPresentation(content, { ...contentPresentation, [key]: edited });
      });
      expect(a).toContain(`${name} "${first.id}": missing presentation`);
      expect(b).toHaveLength(1);
      expect(b![0]).toContain("duplicate presentation");
      expect(c).toHaveLength(1);
      expect(c![0]).toContain('"orphan": orphan presentation');
    }
  });

  it("rejects unknown presets, invalid sizes/colors, empty labels and implicit effects", () => {
    const malformed = {
      ...contentPresentation,
      jobs: contentPresentation.jobs.map((row, i) =>
        i === 0 ? { ...row, icon: "missing", mark: "missing", attack: "missing", label: "" } : row,
      ),
      abilities: contentPresentation.abilities.map((row, i) =>
        i === 0 ? { ...row, effect: "missing" } : row,
      ),
      nodes: contentPresentation.nodes.map((row, i) =>
        i === 0 ? { ...row, icon: "missing" } : row,
      ),
      enemies: contentPresentation.enemies.map((row, i) =>
        i === 0
          ? { ...row, shape: "missing", hp: "missing", color: -1, size: { world: 0, px: 0 } }
          : row,
      ),
    } as unknown as PresentationSet;
    const errors = checkPresentation(content, malformed);
    expect(errors.filter((err) => err.endsWith("invalid preset"))).toHaveLength(4);
    expect(errors).toContain('job "warrior": empty label');
    const malformedJob = (change: Partial<JobPresentation>): string[] =>
      checkPresentation(content, {
        ...contentPresentation,
        jobs: [
          { ...contentPresentation.jobs[0]!, ...change },
          ...contentPresentation.jobs.slice(1),
        ],
      });
    expect(malformedJob({ color: 0x1000000 })).toEqual(['job "warrior": invalid preset']);
  });

  it("checks that simple rank marks agree with the job tier", () => {
    const higher = {
      ...content,
      jobs: content.jobs.map((job, i) => (i === 0 ? { ...job, tier: 2 } : job)),
    };
    expect(checkPresentation(higher, contentPresentation)).toEqual([
      'job "warrior": invalid preset',
    ]);
    expect(
      checkPresentation(higher, {
        ...contentPresentation,
        jobs: [
          { ...contentPresentation.jobs[0]!, rankMarks: 1 },
          ...contentPresentation.jobs.slice(1),
        ],
      }),
    ).toEqual([]);
  });

  it("accepts the additional data-only job, but detects missing correspondence", () => {
    const { job, presentation } = extraRows(content);
    const extended = { ...content, jobs: [...content.jobs, job] };
    expect(checkContent(extended)).toEqual([]);
    expect(strictUpgrades(extended)).toEqual([]);
    expect(checkPresentation(extended, contentPresentation)).toEqual([
      `job "${EXTRA_JOB.name}": missing presentation`,
    ]);
    expect(
      checkPresentation(extended, {
        ...contentPresentation,
        jobs: [...contentPresentation.jobs, presentation],
      }),
    ).toEqual([]);
  });

  it("keeps the additional test row isolated when new production tiers are populated", () => {
    const hypotheticalJobs = [1, 2, 3].map((tier) => ({ ...EXTRA_JOB, tier }));
    const extra = extraRows({ jobs: hypotheticalJobs });
    expect(extra.job.tier).toBe(4);
    expect(extra.presentation.rankMarks).toBe(3);
  });

  it("maintains the old labels, attack styles and safe unknown-ID fallbacks", () => {
    const originals = ["warrior", "archer", "mage", "priest"];
    expect(originals.map(jobLabel)).toEqual(["戦士", "弓使い", "魔法使い", "僧侶"]);
    expect(originals.map(attackStyle)).toEqual(["melee", "ranged", "area", "melee"]);
    expect(abilityLabel("fireball")).toBe("火球");
    expect(nodeLabel("revive")).toBe("その場の復活");
    expect(apexKindLabel("boss")).toBe("灯喰い（主）");
    expect(jobPresentation("toString")).toBeUndefined();
    expect(jobLabel("missing")).toBe("missing");
    expect(abilityLabel("missing")).toBe("missing");
    expect(nodeLabel("missing")).toBe("missing");
    expect(apexKindLabel("missing")).toBe("missing");
    expect(attackStyle("missing")).toBe("melee");
    expect(enemyPresentation("missing")).toBe(enemyPresentation("normal"));
  });
});

it("presents the new ranged candidate with its distinct shape and existing ranged effect (#416)", () => {
  const ranged = enemyPresentation("ranged");
  expect(ranged.shape).not.toBe(enemyPresentation("strong").shape);
  expect(ranged.attack).toBe("ranged");
  expect(ranged.label).toContain("遠距離");
});
