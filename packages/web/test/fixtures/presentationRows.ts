import { JOB_PRESENTATIONS as originalJobs } from "../../src/presentationRows.js";
import { EXTRA_JOB_PRESENTATION } from "./extraContentRows.js";

export * from "../../src/presentationRows.js";
export const JOB_PRESENTATIONS = [...originalJobs, EXTRA_JOB_PRESENTATION];
