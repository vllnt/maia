import { registerHooks } from "node:module";

/**
 * Lets Node run a native program's TypeScript entry as written, the
 * reference the native gate compares the executable with: Node strips the
 * types itself, and this hook resolves a relative `./x.js` import to the
 * `./x.ts` file the source holds, as the TypeScript compiler does. Loaded
 * with `node --import`.
 */
registerHooks({
  resolve: (specifier, context, nextResolve) => {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || !specifier.endsWith(".js")) throw error;
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});
