import path from "node:path";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { E2E_ROOT, getRequiredEnv } from "./helpers/env.mjs";
import { startNextServer } from "./helpers/server.mjs";

function parseSelectedTiers(argv) {
  const tiers = [];
  for (const arg of argv) {
    if (arg.startsWith("--tier=")) {
      const raw = arg.slice("--tier=".length);
      for (const part of raw.split(",")) {
        const n = Number(part.trim());
        if (![1, 2, 3, 4].includes(n)) {
          throw new Error(`Invalid --tier value: ${part}. Expected 1, 2, 3, or 4.`);
        }
        if (!tiers.includes(n)) tiers.push(n);
      }
    }
  }
  return tiers.length > 0 ? tiers : [1, 2, 3, 4];
}

async function main() {
  getRequiredEnv();
  const tiers = parseSelectedTiers(process.argv.slice(2));
  const files = tiers.map((t) => path.join(E2E_ROOT, `tier${t}.test.mjs`));

  let ownedServer = null;
  if (!process.env.E2E_BASE_URL) {
    ownedServer = await startNextServer();
    process.env.E2E_BASE_URL = ownedServer.baseUrl;
  }

  let failed = false;
  try {
    const stream = run({
      files,
      concurrency: false,
      timeout: 600000,
    });

    stream.on("test:fail", () => {
      failed = true;
    });

    stream.compose(spec).pipe(process.stdout);

    await new Promise((resolve, reject) => {
      stream.on("end", resolve);
      stream.on("error", (err) => {
        failed = true;
        reject(err);
      });
    });
  } finally {
    if (ownedServer) {
      await ownedServer.stop();
    }
  }

  if (failed) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
