import * as Data from "effect/Data";
import * as Effect from "effect/Effect";

export class LocalNodeLaunchError extends Data.TaggedError(
  "LocalNodeLaunchError",
)<{ readonly message: string }> {}

export const NODE_EXECUTABLE = "maia-node";

/**
 * The install line of the documentation for the Node, naming `version` in
 * place of `canary`. `--ignore-scripts` keeps pnpm 11 and later from stopping
 * to ask about install scripts Maia does not need, and the exclusion keeps it
 * from skipping a release published within the last day. The copy import
 * gives the native process host one link: the Node refuses an artifact that
 * pnpm hard-linked from its store. The line names `copy`: pnpm 11.28 drops
 * `clone-or-copy` from the command line and then hard-links. The pages under
 * `docs/` and the Node's README show this line, and a test reads them.
 */
export const nodeInstallCommand = (version: string) =>
  `pnpm add -g --ignore-scripts --config.package-import-method=copy --config.minimum-release-age-exclude='@maiaos/*' @maiaos/node@${version}`;

export const profileArguments = (profile?: string): readonly string[] =>
  profile === undefined ? [] : ["--profile", profile];

export const failure = (message: string) =>
  new LocalNodeLaunchError({ message });

export const launchFailed = () =>
  failure(
    `The Node could not be started: '${NODE_EXECUTABLE}' is not on the PATH or cannot run.`,
  );

/**
 * The first `maia-node` on the `PATH` may belong to another install, such as
 * an older global one, so a start refuses any version but this CLI's own.
 * `service start` reports the version, so this command runs no `--version`;
 * a release too old to report one counts as an unknown version.
 */
export const matchingNode = (found: string | undefined, version: string) =>
  found === version
    ? Effect.void
    : Effect.fail(
        failure(
          `The '${NODE_EXECUTABLE}' first on the PATH is ${found === undefined || found === "" ? "of an unknown version" : `version ${found}`}, not ${version} like this maia, so this command starts no Node. Install the matching Node with\n  ${nodeInstallCommand(version)}\nor put the folder of the matching ${NODE_EXECUTABLE} first on the PATH.`,
        ),
      );
