// Amber Trend Desk — sandbox entrypoint for predicted-crypto-week-02.
// The live bot (bot.mjs) runs on the entrant's own machine against predicted.gg;
// this offline program only hands the bind receipt to the grader.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outDir, { recursive: true });
try {
  copyFileSync(join(botDir, 'PREDICTED.json'), join(outDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${botDir}: ${(err as Error).message}`);
  process.exit(1);
}
