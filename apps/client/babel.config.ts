import { createRequire } from "node:module";
import { dirname, sep } from "node:path";

const require = createRequire(import.meta.url);
const expoRequire = createRequire(require.resolve("expo/package.json"));
const effectRoot = dirname(dirname(require.resolve("effect/Context")));

type BabelApi = {
  readonly caller: (
    read: (caller?: { readonly platform?: string }) => boolean,
  ) => boolean;
};

export default (api: BabelApi) => {
  const isWeb = api.caller((caller) => caller?.platform === "web");
  return {
    overrides: isWeb
      ? [
          {
            // Expo's loose spread copies Effect prototype getters as undefined.
            assumptions: { setSpreadProperties: false },
            test: (filename: string) =>
              filename.startsWith(`${effectRoot}${sep}`),
          },
        ]
      : [],
    presets: [expoRequire.resolve("babel-preset-expo")],
  };
};
