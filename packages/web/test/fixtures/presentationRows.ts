import { JOB_PRESENTATIONS as originalJobs } from "../../src/presentationRows.js";
import { defaultContent as originalContent } from "../../../core/dist/content/default.js";
import { extraRows } from "./extraContentRows.js";

export * from "../../src/presentationRows.js";
export const JOB_PRESENTATIONS = [...originalJobs, extraRows(originalContent()).presentation];
