import { attachSessionWorker, type WorkerMessagePort } from "@g-iolite/session";

attachSessionWorker(self as unknown as WorkerMessagePort);
