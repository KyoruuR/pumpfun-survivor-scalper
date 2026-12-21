// Entrypoint for the pumpfun-replay grader: `node main.ts` speaks
// agent-fun/replay/v2 over stdin/stdout via the vendored SDK shim.
// The hello message carries the caps (max open positions, order size cap,
// orders per batch) and the slot the first batch lands on; every batch
// after that is answered with orders decided from its events alone.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
