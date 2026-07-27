import { resolve } from "node:path";

import { build } from "esbuild";

const repositoryRoot = resolve(import.meta.dirname, "..");

await build({
  entryPoints: [resolve(repositoryRoot, "packages/cli/src/cli.ts")],
  outfile: resolve(repositoryRoot, "packages/cli/dist/cli.js"),
  bundle: true,
  platform: "node",
  target: "node20",
  format: "esm",
  legalComments: "none",
  sourcemap: false,
  banner: {
    js: "import { createRequire as __skillguardCreateRequire } from 'node:module'; const require = __skillguardCreateRequire(import.meta.url);",
  },
});
