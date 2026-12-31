import { parentPort, workerData } from "node:worker_threads";
import { usageReport } from "./report.js";

const { dir, days } = workerData;
parentPort!.postMessage(usageReport(dir, days));
