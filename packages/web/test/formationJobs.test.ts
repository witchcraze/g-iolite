import { describe, expect, it } from "vitest";
import { jobLineages } from "@g-iolite/session";
import { preferredJobChoices, visibleJobChoices } from "../src/formationJobs.js";

describe("formation job presentation", () => {
  it("keeps all available basic jobs and does not create options", () => {
    const opened = ["warrior", "mage"];
    const preferred = preferredJobChoices(opened);
    expect(preferred).toEqual(opened);
    expect(visibleJobChoices(opened, preferred, "knight", false)).toEqual(opened);
  });

  it("prioritizes each highest opened lineage and retains only this squad's lower selection", () => {
    const opened = ["warrior", "archer", "mage", "knight", "ranger", "paladin"];
    const preferred = preferredJobChoices(opened);
    expect(preferred).toEqual(["mage", "ranger", "paladin"]);
    expect(visibleJobChoices(opened, preferred, "warrior", false)).toEqual([
      "mage",
      "ranger",
      "paladin",
      "warrior",
    ]);
    expect(visibleJobChoices(opened, preferred, "paladin", false)).toEqual(preferred);
    expect(visibleJobChoices(opened, preferred, "warrior", true)).toEqual(opened);
    expect(opened).toEqual(["warrior", "archer", "mage", "knight", "ranger", "paladin"]);
  });

  it("keeps the highest each of all lineages and any unmapped option", () => {
    const opened = [...jobLineages().flat(), "future"];
    expect(preferredJobChoices(opened)).toEqual([
      "paladin",
      "bowmaster",
      "archmage",
      "saint",
      "future",
    ]);
    expect(visibleJobChoices(opened, preferredJobChoices(opened), "future", false)).toContain(
      "future",
    );
    // Projection is fresh, not the writable chart authority.
    const local = jobLineages();
    expect(local).not.toBe(jobLineages());
  });
});
