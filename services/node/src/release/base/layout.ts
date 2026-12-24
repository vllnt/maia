import { isAbsolute, join } from "node:path";

import { resolveMaiaHome } from "@maiaos/agent";
import {
  type InstallableChannel,
  installableChannelOf,
  parseVersion,
} from "@maiaos/protocol";
import { shellQuote } from "@maiaos/sdk/node/effect";
import { Config, Effect, Option } from "effect";

import { NODE_BUNDLE_FILES } from "../../bundle/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/** The first line of `current`; a build reads this format and refuses any other. */
export const POINTER_FORMAT = "maia.release-current/v1";

/**
 * The release asset that freezes the install: the three files of the pnpm
 * project the build tested and the pnpm version that ran it.
 */
export const PROJECT_ASSET = "maia-install.json";

/** The release asset that lists the digest of every other asset. */
export const CHECKSUMS_ASSET = "SHA256SUMS";

/** The programs a launcher starts, each one bundle of the installed version. */
export const PROGRAMS = {
  maia: "node_modules/@maiaos/cli/dist/bin/maia.mjs",
  ["maia-node"]: `node_modules/@maiaos/node/dist/bin/${NODE_BUNDLE_FILES.launcher}`,
} as const;

export type ReleaseProgram = keyof typeof PROGRAMS;

/** The release manifest of an installed or staged version, beside the Node's bundle. */
export const RELEASE_MANIFEST =
  "node_modules/@maiaos/node/dist/bin/maia-node.release.json";

/** Every process-host helper of the package starts with this; the Node refuses to start with a hard-linked copy. */
export const HELPER_PREFIX = "maia-process-host-";

export type ReleaseLayout = {
  readonly binDirectory: string;
  readonly installLock: string;
  readonly locksDirectory: string;
  readonly pointer: string;
  readonly root: string;
  readonly updatesDirectory: string;
  readonly versionsDirectory: string;
};

/** The Maia home a command works on: the override, `MAIA_HOME`, else `~/.maia`. */
export const homeOf = (override: string | undefined) =>
  override === undefined
    ? Config.option(Config.String("MAIA_HOME")).pipe(
        Effect.orDie,
        Effect.map((home) =>
          resolveMaiaHome(
            Option.match(home, {
              onNone: () => ({}),
              onSome: (configured) => ({ ["MAIA_HOME"]: configured }),
            }),
          ),
        ),
      )
    : Effect.succeed(override);

/** Where one Maia home keeps installed versions, the selection and the locks. */
export const layoutOf = (root: string): ReleaseLayout => ({
  binDirectory: join(root, "bin"),
  installLock: join(root, "locks", "install.lock"),
  locksDirectory: join(root, "locks"),
  pointer: join(root, "current"),
  root,
  updatesDirectory: join(root, "updates"),
  versionsDirectory: join(root, "versions"),
});

export const versionDirectory = (
  layout: ReleaseLayout,
  version: string,
): string => join(layout.versionsDirectory, version);

/** A program's bundle inside one version directory (or its staging directory). */
export const bundleIn = (directory: string, program: ReleaseProgram): string =>
  join(directory, PROGRAMS[program]);

export const programPath = (
  layout: ReleaseLayout,
  version: string,
  program: ReleaseProgram,
): string => bundleIn(versionDirectory(layout, version), program);

/** A refusal: the command understood the request and will not act on it. */
export const refuse = (message: string, retryable = false): NodeRuntimeError =>
  makeNodeRuntimeError("release_refused", message, retryable);

/** The text of a name someone else chose, cut short and without control characters. */
export const quoted = (text: string): string =>
  `'${text.slice(0, 64).replaceAll(/[\p{C}]/gu, "�")}'`;

/**
 * A version Maia may install: `X.Y.Z-canary.N` or `X.Y.Z-nightly.YYYYMMDD.N`.
 * The channel rules refuse stable, next and every other shape (D-202). A
 * passing version also makes a safe directory name.
 */
export const installableVersion = (
  text: string,
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.try({
    catch: () =>
      refuse(
        `${quoted(text)} is not a version this build installs: use an exact X.Y.Z-nightly.YYYYMMDD.N or X.Y.Z-canary.N version. Maia ships canary builds only (D-202).`,
      ),
    try: () => {
      installableChannelOf(text);
      return text;
    },
  });

export const channelOfVersion = (version: string): InstallableChannel =>
  installableChannelOf(version);

const buildKey = (version: string): readonly number[] => {
  const { major, minor, patch, prerelease } = parseVersion(version);
  return [major, minor, patch, ...prerelease.slice(1).map(Number)];
};

/** Orders two installable versions of one channel by build, oldest first. */
export const compareVersions = (left: string, right: string): number => {
  const [a, b] = [buildKey(left), buildKey(right)];
  const differing = a.findIndex((part, index) => part !== b[index]);
  return differing < 0 ? 0 : (a[differing] ?? 0) - (b[differing] ?? 0);
};

/**
 * What `current` records. `profile` is the one profile this home serves: the
 * first `release use` binds it, and a start or a switch for another profile
 * stops until a later slice adds a rebind.
 */
export type Selection = {
  readonly current: string;
  readonly interpreter: string;
  readonly previous?: string;
  readonly profile: string;
};

const plainLine = (text: string): boolean =>
  text.length > 0 && !/[\r\n\0]/u.test(text);

const usableFields = (interpreter: string, profile: string): boolean =>
  plainLine(interpreter) && isAbsolute(interpreter) && plainLine(profile);

/**
 * The pointer file: five lines, so the launcher reads the first three with the
 * shell alone.
 */
export const encodeSelection = (selection: Selection): string =>
  `${POINTER_FORMAT}\n${selection.current}\n${selection.interpreter}\n${selection.profile}\n${selection.previous ?? ""}\n`;

const unknownFormat = (format: string | undefined): NodeRuntimeError =>
  refuse(
    `The selected-version file has format ${quoted(format ?? "")}; this build reads ${POINTER_FORMAT}. Use a newer maia-node.`,
  );

const malformedSelection = (): NodeRuntimeError =>
  refuse("The selected-version file is malformed; maia-node did not write it.");

/** Reads a pointer file, refusing an unknown format before anything else. */
export const decodeSelection = (
  text: string,
): Effect.Effect<Selection, NodeRuntimeError> =>
  Effect.gen(function* () {
    const [format, current, interpreter, profile, previous, end, ...rest] =
      text.split("\n");
    if (format !== POINTER_FORMAT) {
      return yield* Effect.fail(unknownFormat(format));
    }
    if (
      end !== "" ||
      rest.length > 0 ||
      current === undefined ||
      interpreter === undefined ||
      profile === undefined ||
      previous === undefined ||
      !usableFields(interpreter, profile)
    ) {
      return yield* Effect.fail(malformedSelection());
    }
    yield* installableVersion(current);
    if (previous !== "") yield* installableVersion(previous);
    return {
      current,
      interpreter,
      ...(previous === "" ? {} : { previous }),
      profile,
    };
  });

const LAUNCHER_CHECKS = [
  "refuse() { printf '%s\\n' \"maia: $1\" >&2; exit 78; }",
  "unset NODE_OPTIONS NODE_PATH",
  '{ IFS= read -r format && IFS= read -r version && IFS= read -r node; } < "$ROOT/current" || refuse "no version is selected; run \'maia-node release use <version>\'."',
  `case $format in ${POINTER_FORMAT}) ;; *) refuse "the selected-version file has an unknown format; use a newer maia-node." ;; esac`,
  `case $version in ''|.*|*[!0-9A-Za-z.-]*) refuse "the selected-version file is malformed." ;; esac`,
] as const;

/**
 * The launcher for one program. It reads the selection, refuses a file it does
 * not know, clears the variables that redirect Node, and execs the pinned
 * interpreter on the selected version's bundle. The Node checks its own start
 * (`guardManagedStart`), so a start that skips the launcher meets the same check.
 */
export const launcherScript = (
  layout: ReleaseLayout,
  program: ReleaseProgram,
): string =>
  [
    "#!/bin/sh",
    `ROOT=${shellQuote(layout.root)}`,
    ...LAUNCHER_CHECKS,
    `exec "$node" "$ROOT/versions/$version/${PROGRAMS[program]}" "$@"`,
    "",
  ].join("\n");
