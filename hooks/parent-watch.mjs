/**
 * A worker thread that ends its process and its process group when the parent process is gone, also while the main
 * thread waits for a synchronous call. `workerData`: the id of the parent process.
 */
import { workerData } from "node:worker_threads";

const EVERY_MS = 250;

setInterval(() => {
  if (process.ppid !== workerData) process.kill(-process.pid, "SIGKILL");
}, EVERY_MS);
