import { parentPort, workerData } from 'node:worker_threads';
import { writeJsonAtomically } from '../lib/atomic-write.js';

Date.now = () => 1_700_000_000_000;
const gate = new Int32Array(workerData.gate);
Atomics.wait(gate, 0, 0);
for (let index = 0; index < workerData.writes; index += 1) {
  writeJsonAtomically(workerData.target, { worker: workerData.worker, index });
}
parentPort.postMessage('done');
