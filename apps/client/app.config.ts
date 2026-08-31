import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  experiments: {
    typedRoutes: true,
  },
  name: "Maia",
  orientation: "default",
  plugins: ["expo-router"],
  scheme: "maia",
  slug: "maia-client",
  userInterfaceStyle: "automatic",
  version: "0.0.0",
  web: {
    bundler: "metro",
    output: "single",
  },
});
