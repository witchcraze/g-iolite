// Only the fixture's Vite build resolves the core barrel to this data module.
// Use the actual compiled default tables, with one additional test row.
// The normal core and rules do not get an alternate content loader.
import { defaultContent as originalContent } from "../../../core/dist/content/default.js";
import { extraRows } from "./extraContentRows.js";

export { BOSS_HP } from "../../../core/dist/content/default.js";
const original = originalContent();
const content = { ...original, jobs: [...original.jobs, extraRows(original).job] };
export function defaultContent() {
  return content;
}
