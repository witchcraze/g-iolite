import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

function resolveWorkerUrl(): URL {
  const siblingJs = new URL("./worker.js", import.meta.url);
  if (existsSync(fileURLToPath(siblingJs))) {
    return siblingJs;
  }
  const distJs = new URL("../dist/worker.js", import.meta.url);
  if (existsSync(fileURLToPath(distJs))) {
    return distJs;
  }
  throw new Error("batch: compiled worker.js not found; run `npm run typecheck` (tsc -b) first");
}

interface WorkerResponse<R> {
  taskIdx: number;
  result?: R;
  error?: string;
}

/**
 * runInWorkerPool dispatches `tasks` across up to `workerCount` worker_threads
 * and returns results in exact task index order.
 */
export async function runInWorkerPool<T, R>(
  tasks: readonly T[],
  workerCount: number,
): Promise<R[]> {
  if (tasks.length === 0) {
    return [];
  }
  const count = Math.max(1, Math.min(Math.trunc(workerCount), tasks.length));
  const workerUrl = resolveWorkerUrl();
  const results = new Array<R>(tasks.length);

  return new Promise<R[]>((resolve, reject) => {
    let nextTask = 0;
    let completed = 0;
    let settled = false;
    const workers: Worker[] = [];

    const cleanup = (): void => {
      for (const w of workers) {
        void w.terminate();
      }
    };

    const fail = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const dispatch = (w: Worker): void => {
      if (settled || nextTask >= tasks.length) {
        return;
      }
      const taskIdx = nextTask++;
      w.postMessage({ taskIdx, task: tasks[taskIdx] });
    };

    try {
      for (let i = 0; i < count; i++) {
        const w = new Worker(workerUrl);
        workers.push(w);
        w.on("message", (msg: WorkerResponse<R>) => {
          if (settled) {
            return;
          }
          if (msg.error !== undefined) {
            fail(new Error(msg.error));
            return;
          }
          results[msg.taskIdx] = msg.result as R;
          completed++;
          if (completed === tasks.length) {
            settled = true;
            cleanup();
            resolve(results);
          } else {
            dispatch(w);
          }
        });
        w.on("error", (err) => {
          fail(err instanceof Error ? err : new Error(String(err)));
        });
        w.on("exit", (code) => {
          if (!settled && code !== 0) {
            fail(new Error(`batch: worker exited with code ${code}`));
          }
        });
        dispatch(w);
      }
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
    }
  });
}
