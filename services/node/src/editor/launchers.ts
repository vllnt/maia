import { basename, dirname, isAbsolute } from "node:path";

import {
  type Editor,
  isEditorId,
  MAX_EDITOR_LABEL_LENGTH,
  MAX_EDITORS,
} from "@maiaos/protocol";
import { Config, Duration, Effect, Option, Schema } from "effect";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

import { resolveHarnessExecutable } from "../harness/installed/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";

/** What one open starts the editor on: a folder, or a file at a line. */
export type LaunchTarget = {
  readonly cwd: string;
  readonly folder: boolean;
  readonly line?: number;
  readonly path: string;
};

/** How the Node starts one editor on a folder or a file. */
export type EditorLauncher = {
  readonly argumentsFor: (target: LaunchTarget) => readonly string[];
  readonly editor: Editor;
  readonly executable: string;
};

/** The editors the Node can open, and the one it opens when a request names none. */
export type EditorLaunchers = {
  readonly defaultEditorId?: string;
  readonly launchers: readonly EditorLauncher[];
};

/** The `[node]` keys that name the person's own editor. */
export type EditorSettings = {
  readonly editorArguments?: string;
  readonly editorCommand?: string;
};

/** The id of the editor `config.toml` names. */
export const CONFIGURED_EDITOR_ID = "configured";

const OPEN = "/usr/bin/open";
const OSASCRIPT = "/usr/bin/osascript";

/**
 * Asks Launch Services for the applications that hold the editor role for
 * source code, and the default one, by bundle id and display name. The
 * machine names its editors: the Node builds none in.
 */
const DETECT_SCRIPT = `ObjC.import("AppKit");
ObjC.import("CoreServices");
const type = $("public.source-code");
const ids = ObjC.castRefToObject($.LSCopyAllRoleHandlersForContentType(type, $.kLSRolesEditor));
const fallback = ObjC.castRefToObject($.LSCopyDefaultRoleHandlerForContentType(type, $.kLSRolesEditor));
const apps = [];
for (let index = 0; index < (ids.isNil() ? 0 : ids.count); index++) {
  const id = ObjC.unwrap(ids.objectAtIndex(index));
  const url = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(id);
  if (!url.isNil()) apps.push({ id, label: ObjC.unwrap($.NSFileManager.defaultManager.displayNameAtPath(url.path)) });
}
JSON.stringify(fallback.isNil() ? { apps } : { apps, fallback: ObjC.unwrap(fallback) });`;

const detectedSchema = Schema.fromJsonString(
  Schema.Struct({
    apps: Schema.Array(
      Schema.Struct({ id: Schema.String, label: Schema.String }),
    ),
    fallback: Schema.optionalKey(Schema.String),
  }),
);

/** The environment an editor starts with: the person's session, not the Node's own variables. */
const INHERITED_NAMES = [
  "DISPLAY",
  "HOME",
  "LANG",
  "PATH",
  "TMPDIR",
  "USER",
  "WAYLAND_DISPLAY",
  "XDG_RUNTIME_DIR",
] as const;

const inheritedEnvironment: Effect.Effect<Record<string, string>> = Effect.map(
  Effect.forEach(INHERITED_NAMES, (name) =>
    Effect.map(
      Effect.orElseSucceed(Config.option(Config.String(name)), Option.none),
      (value) => (Option.isSome(value) ? [[name, value.value] as const] : []),
    ),
  ),
  (pairs) => Object.fromEntries(pairs.flat()),
);

const labelOf = (text: string) => text.slice(0, MAX_EDITOR_LABEL_LENGTH);

const detectedLauncher = ({
  id,
  label,
}: {
  readonly id: string;
  readonly label: string;
}): EditorLauncher => ({
  argumentsFor: ({ path }) => ["-b", id, path],
  editor: { available: true, id, label: labelOf(label), source: "detected" },
  executable: OPEN,
});

/** What Launch Services names: the editor applications and the default one. */
const askLaunchServices = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner;
  const text = yield* spawner.string(
    ChildProcess.make(OSASCRIPT, ["-l", "JavaScript", "-e", DETECT_SCRIPT], {
      env: yield* inheritedEnvironment,
      extendEnv: false,
      stdin: "ignore",
    }),
  );
  return yield* Schema.decodeUnknownEffect(detectedSchema)(text);
});

type Detected = {
  readonly fallback?: string;
  readonly launchers: readonly EditorLauncher[];
};

/** The applications this macOS machine holds as editors of source code; none elsewhere or when it cannot tell. */
const detectedLaunchers = (
  platform: NodeJS.Platform,
): Effect.Effect<Detected, never, ChildProcessSpawner> =>
  platform === "darwin"
    ? askLaunchServices.pipe(
        Effect.map(({ apps, ...fallback }) => ({
          ...fallback,
          launchers: apps
            .filter(({ id, label }) => isEditorId(id) && label !== "")
            .map(detectedLauncher)
            .toSorted((left, right) =>
              left.editor.label.localeCompare(right.editor.label),
            ),
        })),
        Effect.timeout(Duration.seconds(10)),
        Effect.orElseSucceed((): Detected => ({ launchers: [] })),
      )
    : Effect.succeed({ launchers: [] });

/**
 * A folder opens with its path alone. For a file, `{path}` becomes the file
 * and `{line}` the line, or 1 without one, in one pass: a file name that
 * holds `{line}` keeps it.
 */
const fillArguments =
  (words: readonly string[]) =>
  ({ folder, line, path }: LaunchTarget) =>
    folder
      ? [path]
      : words.map((word) =>
          word.replaceAll(/\{(path|line)\}/gu, (_, name) =>
            name === "path" ? path : String(line ?? 1),
          ),
        );

/**
 * The editor `config.toml` names: its command on the Node's PATH, or the
 * absolute path, with its words split on spaces and no shell.
 */
export const configuredLauncher = (
  settings: EditorSettings,
  searchPath: string,
): Effect.Effect<Option.Option<EditorLauncher>> => {
  const command = settings.editorCommand;
  if (command === undefined) return Effect.succeed(Option.none());
  const words = (settings.editorArguments ?? "{path}")
    .split(" ")
    .filter((word) => word !== "");
  return resolveHarnessExecutable(
    { executableNames: [basename(command)] },
    isAbsolute(command) ? dirname(command) : searchPath,
  ).pipe(
    Effect.map((resolution) =>
      Option.some<EditorLauncher>({
        argumentsFor: fillArguments(words),
        editor: {
          available: resolution.state === "resolved",
          id: CONFIGURED_EDITOR_ID,
          label: labelOf(basename(command)),
          source: "configured",
        },
        executable:
          resolution.state === "resolved"
            ? resolution.executable.path
            : command,
      }),
    ),
  );
};

/**
 * Every editor the Node can open, the configured one first, at most
 * `MAX_EDITORS`. The default is the configured editor when the Node finds
 * it, else the machine's default editor of source code, else the first.
 */
export const listEditorLaunchers = (input: {
  readonly platform: NodeJS.Platform;
  readonly searchPath: string;
  readonly settings: EditorSettings;
}): Effect.Effect<EditorLaunchers, never, ChildProcessSpawner> =>
  Effect.gen(function* () {
    const configured = yield* configuredLauncher(
      input.settings,
      input.searchPath,
    );
    const detected = yield* detectedLaunchers(input.platform);
    const launchers = [
      ...Option.toArray(configured),
      ...detected.launchers,
    ].slice(0, MAX_EDITORS);
    const available = launchers.filter(({ editor }) => editor.available);
    const preferred =
      available.find(({ editor }) => editor.source === "configured") ??
      available.find(({ editor }) => editor.id === detected.fallback) ??
      available[0];
    return {
      ...(preferred === undefined
        ? {}
        : { defaultEditorId: preferred.editor.id }),
      launchers,
    };
  });

/** How long the Node waits for an editor's command to fail before it lets it run. */
const LAUNCH_GRACE = Duration.seconds(2);

const couldNotOpen = (label: string): NodeRuntimeError =>
  makeNodeRuntimeError("internal_error", `${label} did not open.`, true);

/** The editor's command in its own process group, with the person's session environment and no shell. */
const editorCommand = (launcher: EditorLauncher, target: LaunchTarget) =>
  Effect.map(inheritedEnvironment, (environment) =>
    ChildProcess.make(launcher.executable, [...launcher.argumentsFor(target)], {
      cwd: target.cwd,
      detached: true,
      env: environment,
      extendEnv: false,
      stderr: "ignore",
      stdin: "ignore",
      stdout: "ignore",
    }),
  );

/**
 * Starts the editor on `target`. A command that exits with a failure within
 * two seconds fails the open; one that ends well or keeps running is the
 * editor's own from then on. An interrupted request still waits those two
 * seconds, so it never stops an editor that started.
 */
export const launchEditor = (
  launcher: EditorLauncher,
  target: LaunchTarget,
): Effect.Effect<void, NodeRuntimeError, ChildProcessSpawner> =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner;
      const handle = yield* spawner.spawn(
        yield* editorCommand(launcher, target),
      );
      const exit = yield* Effect.timeoutOption(handle.exitCode, LAUNCH_GRACE);
      if (Option.isSome(exit) && Number(exit.value) !== 0)
        return yield* Effect.fail(couldNotOpen(launcher.editor.label));
      // The editor's process group outlives the request: closing the scope leaves it alone.
      yield* handle.unref;
    }),
  ).pipe(
    Effect.uninterruptible,
    Effect.catchTag("PlatformError", () =>
      Effect.fail(couldNotOpen(launcher.editor.label)),
    ),
  );
