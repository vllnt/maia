import { rm, writeFile } from "node:fs/promises";
import { builtinModules } from "node:module";
import { fileURLToPath, URL } from "node:url";

import { build } from "esbuild";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const sourcePath = fileURLToPath(
  new URL("../src/managed-worker/main.ts", import.meta.url),
);
const outputPath = fileURLToPath(
  new URL("../dist/managed-worker/main.js", import.meta.url),
);
const metafilePath = fileURLToPath(
  new URL("../dist/managed-worker/main.meta.json", import.meta.url),
);
const telemetryShim = fileURLToPath(
  new URL("opentelemetry-api-shim.mjs", import.meta.url),
);

await rm(outputPath, { force: true });
const result = await build({
  absWorkingDir: packageRoot,
  alias: { "@opentelemetry/api": telemetryShim },
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  bundle: true,
  define: {
    "process.env.WS_NO_BUFFER_UTIL": '"1"',
    "process.env.WS_NO_UTF_8_VALIDATE": '"1"',
  },
  entryPoints: [sourcePath],
  format: "esm",
  logLevel: "warning",
  metafile: true,
  outfile: outputPath,
  platform: "node",
  target: "node24",
});

const builtinModuleSet = new Set([
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
]);
const nonBuiltinImports = Object.values(result.metafile.outputs).flatMap(
  (output) =>
    output.imports.filter(
      ({ external, path }) => external && !builtinModuleSet.has(path),
    ),
);
if (nonBuiltinImports.length > 0) {
  throw new Error("The managed Pi worker bundle has a non-platform import.");
}
await writeFile(metafilePath, `${JSON.stringify(result.metafile)}\n`, {
  encoding: "utf8",
  mode: 0o644,
});
