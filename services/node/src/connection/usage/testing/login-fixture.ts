import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import { Deferred, type Duration, Effect, Exit } from "effect";
import { TestClock } from "effect/testing";

import type { NodeRuntimeError } from "../../../runtime/errors/index.js";
import type {
  ManagedProcess,
  ProcessResourceLaunchRequest,
} from "../../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../../runtime/process/resource/index.js";
import { parseClaudeStatus } from "../../system/index.js";
import { makeClaudeLoginService } from "../claude-login.js";

/** The shape claude 2.1.327 prints, with made-up values. */
export const LINK =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=client&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Aprofile&state=s";
export const GOOD_CODE = "good-code#state_value";
/** Exits 0 but leaves the account signed out. */
export const SIGNED_OUT_CODE = "signed-out#state_value";
/** Exits 0 and signs in, but prints a status Maia cannot parse. */
export const UNREADABLE_CODE = "unreadable#state_value";
/** Takes the code and never exits. */
export const HANGING_CODE = "hang#state_value";

type Mode = "mute" | "silent" | "slowStatus" | "waits";

/** The `auth login` branch of the fake `claude`. */
const loginScript = (records: string, mode: Mode) => [
  'if [ "$1 $2" = "auth login" ]; then',
  `  previous=$(tail -n 1 '${records}/login.pid' 2>/dev/null)`,
  `  if [ -n "$previous" ] && kill -0 "$previous" 2>/dev/null; then printf '%s\\n' "$previous" >> '${records}/overlap'; fi`,
  `  /usr/bin/env > '${records}/login.env'`,
  `  printf '%s\\n' "$*" > '${records}/login.args'`,
  `  printf '%s\\n' "$PWD" > '${records}/login.cwd'`,
  `  printf '%s\\n' "$$" >> '${records}/login.pid'`,
  ...(mode === "silent" ? ["  exit 1"] : []),
  ...(mode === "mute" ? ["  sleep 300; exit 1"] : []),
  "  sleep 300 </dev/null >/dev/null 2>&1 &",
  `  printf '%s\\n' "$!" >> '${records}/child.pid'`,
  "  printf 'Opening browser to sign in\\n'",
  "  printf '%s\\n' 'Try https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback'",
  `  printf '%s\\n' "If the browser didn't open, visit: ${LINK}"`,
  "  printf 'Paste code here if prompted > '",
  "  IFS= read -r code",
  "  sleep 0.2",
  `  printf '%s\\n' "$code" >> '${records}/codes'`,
  `  if [ "$code" = '${HANGING_CODE}' ]; then sleep 300; exit 0; fi`,
  `  if [ "$code" = '${GOOD_CODE}' ]; then : > "$CLAUDE_CONFIG_DIR/signed-in"; exit 0; fi`,
  `  if [ "$code" = '${UNREADABLE_CODE}' ]; then : > "$CLAUDE_CONFIG_DIR/unreadable"; exit 0; fi`,
  `  if [ "$code" = '${SIGNED_OUT_CODE}' ]; then exit 0; fi`,
  "  printf 'Invalid code\\n' >&2; exit 1",
  "fi",
];

/** The `auth status --json` branch of the fake `claude`. */
const statusScript = (records: string, mode: Mode) => [
  'if [ "$*" = "auth status --json" ]; then',
  `  printf '%s\\n' "$DISABLE_AUTOUPDATER" > '${records}/status.autoupdater'`,
  ...(mode === "slowStatus" ? ["  sleep 300"] : []),
  "  if [ -f \"$CLAUDE_CONFIG_DIR/unreadable\" ]; then printf 'not json\\n'; exit 0; fi",
  '  if [ -f "$CLAUDE_CONFIG_DIR/signed-in" ]; then',
  `    printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0`,
  "  fi",
  `  printf '%s\\n' '{"loggedIn":false}'; exit 1`,
  "fi",
];

/**
 * A fake `claude`. `auth login` notes a login still running from before,
 * records its environment, arguments, folder and pid, starts a child that
 * outlives nothing on its own, prints what the real CLI prints (a localhost
 * link first) and reads one line; the good code marks the root signed in.
 * `silent` exits before it prints a link and `mute` never prints one.
 * `auth status --json` reports the mark; under `slowStatus` it never answers.
 */
const fakeClaude = (records: string, mode: Mode) =>
  [
    "#!/bin/sh",
    ...loginScript(records, mode),
    ...statusScript(records, mode),
    "exit 64",
    "",
  ].join("\n");

type FixtureOptions = {
  readonly mode?: Mode;
};

/** What the first `claude auth login` and `auth status` runs did, as the manager saw them. */
type LoginEvents = {
  readonly inputClosed: Deferred.Deferred<void>;
  readonly spawned: Deferred.Deferred<void>;
  readonly statusSpawned: Deferred.Deferred<void>;
};

const signal = (deferred: Deferred.Deferred<void>) =>
  Deferred.done(deferred, Exit.void);

/** The same process, telling the test when its input closes. */
const observed = (
  launched: ManagedProcess,
  events: LoginEvents,
): ManagedProcess => {
  if (launched.control !== "process") return launched;
  const input = launched.standardInput;
  return {
    ...launched,
    ...(input === undefined
      ? {}
      : {
          standardInput: {
            ...input,
            close: input.close.pipe(
              Effect.tap(() => signal(events.inputClosed)),
            ),
          },
        }),
  };
};

const prepareFiles = async (mode: Mode) => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "maia-claude-login-")),
  );
  const [bin, home, records, root, temporaryDirectory] = [
    "bin",
    "home",
    "records",
    "root",
    "tmp",
  ].map((name) => join(base, name)) as [string, string, string, string, string];
  await Promise.all(
    [bin, home, records, root, temporaryDirectory].map((path) =>
      mkdir(path, { mode: 0o700 }),
    ),
  );
  await writeFile(join(bin, "claude"), fakeClaude(records, mode));
  await chmod(join(bin, "claude"), 0o755);
  return { base, bin, home, records, root, temporaryDirectory };
};

/** The manager, noting each launch and telling the test when one starts. */
const watchedManager = (
  managed: ReturnType<typeof makeTestProcessResourceManager>,
  launches: ProcessResourceLaunchRequest[],
  events: LoginEvents,
) => ({
  ...managed.manager,
  spawn: (request: ProcessResourceLaunchRequest) => {
    launches.push(request);
    if (request.arguments_[1] !== "login")
      return managed.manager
        .spawn(request)
        .pipe(Effect.tap(() => signal(events.statusSpawned)));
    return managed.manager.spawn(request).pipe(
      Effect.map((launched) => observed(launched, events)),
      Effect.tap(() => signal(events.spawned)),
    );
  },
});

export const fixture = (options: FixtureOptions = {}) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const files = await prepareFiles(options.mode ?? "waits");
      // Every launch goes through the manager, which keeps each live tree.
      const managed = makeTestProcessResourceManager();
      const launches: ProcessResourceLaunchRequest[] = [];
      const events: LoginEvents = {
        inputClosed: Deferred.makeUnsafe(),
        spawned: Deferred.makeUnsafe(),
        statusSpawned: Deferred.makeUnsafe(),
      };
      const manager = watchedManager(managed, launches, events);
      const target = {
        connectionId: "connection_claude",
        root: files.root,
        temporaryDirectory: files.temporaryDirectory,
      };
      return { ...files, events, launches, managed, manager, target };
    }),
    (made) =>
      Effect.promise(() => rm(made.base, { force: true, recursive: true })),
  );

type Fixture = Effect.Success<ReturnType<typeof fixture>>;

export const serviceFor = (
  made: Fixture,
  options: {
    readonly manager?: Fixture["manager"];
    /** Resolves the binary after this gate opens, as a database read takes its time, or fails as a revoked approval does. */
    readonly resolveGate?: Effect.Effect<void, NodeRuntimeError>;
  } = {},
) =>
  makeClaudeLoginService({
    environment: { ["HOME"]: made.home, ["PATH"]: "/usr/bin:/bin" },
    manager: options.manager ?? made.manager,
    minutes: 15,
    parseStatus: parseClaudeStatus,
    resolveExecutable: () =>
      (options.resolveGate ?? Effect.void).pipe(
        Effect.as({ executable: join(made.bin, "claude") }),
      ),
  });

export const read = (path: string) =>
  Effect.promise(() => readFile(path, "utf8").catch(() => ""));

export const numbers = (path: string) =>
  read(path).pipe(
    Effect.map((text) => text.trim().split("\n").filter(Boolean).map(Number)),
  );

/** A process that still runs: it exists and is no zombie waiting for its parent. */
export const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    const state = execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    return state !== "" && !state.startsWith("Z");
  } catch {
    return false;
  }
};

/** Lets every fiber that a woken one forked run up to its next wait. */
export const settleFibers = Effect.forEach(
  Array.from({ length: 50 }),
  () => Effect.yieldNow,
  { discard: true },
);

/** Moves the test clock past a deadline once the fibers that wait on it have started waiting. */
export const passTime = (duration: Duration.Input) =>
  settleFibers.pipe(Effect.andThen(TestClock.adjust(duration)));

/**
 * A real-time bound on an awaited event, so a missing one fails the test
 * rather than hanging it. The effect runs on the live clock: await a fiber or
 * a Deferred here, never the service itself.
 */
export const withDeadline = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
) =>
  TestClock.withLive(
    effect.pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.die("The awaited event never came."),
      }),
    ),
  );

export const platform = NodeCrypto.layer;
