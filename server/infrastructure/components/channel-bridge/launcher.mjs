// The only entry agents use: applies the channel's proxy, then runs the managed CLI.
import { createChannelBridgeService } from './index.mjs';
import { RuntimeManager } from '../../providers/runtimes.mjs';

const [ROOT, DATA, ...args] = process.argv.slice(2);
const service = createChannelBridgeService({ ROOT, DATA, runtimes: new RuntimeManager(DATA), background: false });
try {
  process.exit(await service.runCli(args));
} catch (error) {
  process.stdout.write(`${JSON.stringify({ ok: false, error: { code: 'HOST_ENTRY', message: error.message } })}\n`);
  process.exit(1);
}
