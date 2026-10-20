// Bundles the server for Lambda into lambda-dist/: one file with every dependency in it, and the
// run.sh the Lambda Web Adapter starts it with. infra/ ships that folder.
//
//   npm run build:lambda

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "lambda-dist");
mkdirSync(out, { recursive: true });

await build({
  entryPoints: [path.join(root, "server/lambda.ts")],
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  // Packages' ES module builds first: jsonc-parser's Node build loads a file by name at run time,
  // which a bundle can't carry.
  mainFields: ["module", "main"],
  outfile: path.join(out, "index.mjs"),
  sourcemap: false,
  minify: false,
  // The JSON imports (schema, example) and pdf-lib bundle in; nothing stays external.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: "warning",
});

// The adapter runs this as the function's "handler"; it has to be executable.
const run = path.join(out, "run.sh");
writeFileSync(run, "#!/bin/bash\nexec node $LAMBDA_TASK_ROOT/index.mjs\n");
chmodSync(run, 0o755);
console.log(`lambda-dist/index.mjs and run.sh written`);
