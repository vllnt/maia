import type { ConfigContext, ExpoConfig } from "expo/config";
import { type ConfigPlugin, withXcodeProject } from "expo/config-plugins";

/**
 * Copies apps/web's static export into the app bundle on every build, where
 * the shell serves it at `maia://app/`. A build without the export fails
 * with the command that makes it, rather than shipping an empty shell.
 */
const COPY_EXPORT = String.raw`set -eu
SOURCE="\${MAIA_WEB_EXPORT:-\${PROJECT_DIR}/../../web/out}"
if [ ! -f "\${SOURCE}/index.html" ]; then
  echo "error: no web export at \${SOURCE}; run: pnpm --filter @maiaos/web build:export"
  exit 1
fi
rsync -a --delete "\${SOURCE}/" "\${TARGET_BUILD_DIR}/\${UNLOCALIZED_RESOURCES_FOLDER_PATH}/web/"
`;

const PHASE = "Copy the Maia web export";

/** The calls of the generated Xcode project this plugin makes. */
type XcodeProject = {
  readonly addBuildPhase: (
    ...phase: readonly [
      files: readonly string[],
      type: "PBXShellScriptBuildPhase",
      name: string,
      target: string,
      options: { readonly shellPath: string; readonly shellScript: string },
    ]
  ) => unknown;
  readonly addBuildProperty: (name: string, value: string) => unknown;
  readonly getFirstTarget: () => { readonly uuid: string };
  readonly pbxItemByComment: (comment: string, section: string) => unknown;
};

const isXcodeProject = (value: unknown): value is XcodeProject =>
  typeof value === "object" &&
  value !== null &&
  [
    "addBuildPhase",
    "addBuildProperty",
    "getFirstTarget",
    "pbxItemByComment",
  ].every((name) => typeof Reflect.get(value, name) === "function");

const withWebExport: ConfigPlugin = (config) =>
  withXcodeProject(config, (modified) => {
    const project: unknown = modified.modResults;
    if (!isXcodeProject(project))
      throw new Error("The generated Xcode project could not be read.");
    const existing: unknown = project.pbxItemByComment(
      PHASE,
      "PBXShellScriptBuildPhase",
    );
    if (existing === undefined || existing === null)
      project.addBuildPhase(
        [],
        "PBXShellScriptBuildPhase",
        PHASE,
        project.getFirstTarget().uuid,
        { shellPath: "/bin/sh", shellScript: COPY_EXPORT },
      );
    project.addBuildProperty("ENABLE_USER_SCRIPT_SANDBOXING", "NO");
    return modified;
  });

export default ({ config }: ConfigContext): ExpoConfig =>
  withWebExport({
    ...config,
    /** The white Maia mark on a black square; iOS applies its own mask. */
    icon: "./assets/icon.png",
    ios: {
      bundleIdentifier: "dev.maia.mobile",
      infoPlist: {
        /** The one exception (owner, 3 Dec): no arbitrary loads, ever. */
        ["NSAppTransportSecurity"]: { ["NSAllowsLocalNetworking"]: true },
        ["NSLocalNetworkUsageDescription"]:
          "Maia reaches the Maia Node you paired with on your network.",
      },
      supportsTablet: true,
    },
    name: "Maia",
    orientation: "default",
    slug: "maia-client",
    userInterfaceStyle: "automatic",
    version: "0.0.0",
  });
