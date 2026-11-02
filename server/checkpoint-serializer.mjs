import { parentPort } from 'node:worker_threads';

parentPort.on('message', ({ version, value }) => {
  try { parentPort.postMessage({ version, json: JSON.stringify(value) }); }
  catch (error) { parentPort.postMessage({ version, error: error.message || String(error) }); }
});
