// Reads one repository inside the project, in a thread of its own: with GitHub each takes seconds, and there may be many.
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { partOf, repositoriesOf } from './audit.js';

if (!isMainThread && workerData?.part) parentPort.postMessage(partOf(workerData.part));

const read = (part) => new Promise((resolve) => {
  const worker = new Worker(new URL(import.meta.url), { workerData: { part } });
  worker.once('message', resolve);
  // Nothing is said of the reason, which could quote a file. A part that is missing is read again by the scan itself.
  worker.once('error', () => resolve(null));
  worker.once('exit', () => resolve(null));
});

export async function readParts(options) {
  const names = repositoriesOf(options.root);
  const parts = new Map();
  const queue = [...names];
  const work = async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      const part = await read({ ...options, name });
      if (part) parts.set(name, part);
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, availableParallelism(), names.length) }, work));
  return parts;
}
