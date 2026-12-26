import { isAbsolute, relative, resolve } from "node:path";

import { defineConfig, type Plugin } from "vite";

/** The file `moduleInputs` writes; `services/node/scripts/bundle/bundle-panel.mjs` reads it by this name. */
const MODULE_INPUTS_FILE = "module-inputs.json";

/**
 * Lists the source files the build bundled, relative to the output directory,
 * in `module-inputs.json`. The Node package ships this build, so its build
 * reads the list to put every bundled package in the Node's third-party
 * notices and SBOM. The file is not part of the page: the Node's copy of the
 * build leaves it out.
 */
const moduleInputs = (): Plugin => {
  let outputDirectory = "";
  return {
    configResolved(config) {
      outputDirectory = resolve(config.root, config.build.outDir);
    },
    generateBundle(_options, bundle) {
      const files = Object.values(bundle)
        .flatMap((output) => (output.type === "chunk" ? output.moduleIds : []))
        .map((id) => id.split("?", 1)[0] ?? id)
        .filter((id) => isAbsolute(id))
        .map((id) => relative(outputDirectory, id));
      this.emitFile({
        fileName: MODULE_INPUTS_FILE,
        source: `${JSON.stringify([...new Set(files)].toSorted(), undefined, 2)}\n`,
        type: "asset",
      });
    },
    name: "maia-module-inputs",
  };
};

/**
 * A static build with relative asset URLs, so the Node can serve it under
 * `/panel/`. Every script and style is an external, content-hashed file: the
 * page carries no inline script, which a `default-src 'self'` policy requires.
 */
export default defineConfig({
  base: "./",
  build: {
    emptyOutDir: true,
    modulePreload: { polyfill: false },
    outDir: "dist",
    target: "es2023",
  },
  plugins: [moduleInputs()],
});
