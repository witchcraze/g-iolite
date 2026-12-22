import { MemoryStore } from "../../src/store/memoryStore.js";
import { describeStore } from "./contract.js";

describeStore("memory", async () => new MemoryStore());
