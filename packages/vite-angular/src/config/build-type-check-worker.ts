import { parentPort } from 'node:worker_threads';
import { createAngularTypeChecker, type AngularTypeCheckRequest } from './build-type-check.js';

const check = createAngularTypeChecker();

parentPort?.on('message', async ({ id, request }: { id: number; request: AngularTypeCheckRequest }) => {
  try {
    parentPort?.postMessage({ id, result: await check(request) });
  } catch (error) {
    parentPort?.postMessage({ id, error: error instanceof Error ? (error.stack ?? error.message) : String(error) });
  }
});
