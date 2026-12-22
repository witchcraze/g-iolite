import { MemoryShortTermStore } from "../../src/shortTerm/memoryShortTermStore.js";
import { describeShortTermStore } from "./contract.js";

let now = 0;

describeShortTermStore(
  "memory",
  async () => new MemoryShortTermStore(() => now),
  async (seconds) => {
    now += seconds * 1000;
  },
);
