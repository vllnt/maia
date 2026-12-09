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
import { it } from "@effect/vitest";
import { Deferred, Duration, Effect, Exit, Fiber, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  type ManagedProcess,
  type ProcessResourceLaunchRequest,
  validateProcessLaunch,
} from "../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";
import { parseClaudeStatus } from "../system/index.js";

import { claudeSignInLink, makeClaudeLoginService } from "./claude-login.js";

/** The shape claude 2.1.327 prints, with made-up values. */
const LINK =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=client&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Aprofile&state=s";
const GOOD_CODE = "good-code#state_value";
/** Exits 0 but leaves the account signed out. */
const SIGNED_OUT_CODE = "signed-out#state_value";
/** Exits 0 and signs in, but prints a status Maia cannot parse. */
const UNREADABLE_CODE = "unreadable#state_value";
/** Takes the code and never exits. */
const HANGING_CODE = "hang#state_value";

type Mode = "mute" | "silent" | "slowStatus" | "waits";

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
    'if [ "$*" = "auth status --json" ]; then',
    `  printf '%s\\n' "$DISABLE_AUTOUPDATER" > '${records}/status.autoupdater'`,
    ...(mode === "slowStatus" ? ["  sleep 300"] : []),
    "  if [ -f \"$CLAUDE_CONFIG_DIR/unreadable\" ]; then printf 'not json\\n'; exit 0; fi",
    '  if [ -f "$CLAUDE_CONFIG_DIR/signed-in" ]; then',
    `    printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0`,
    "  fi",
    `  printf '%s\\n' '{"loggedIn":false}'; exit 1`,
    "fi",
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

const fixture = (options: FixtureOptions = {}) =>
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
      const manager = {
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
      };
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

const serviceFor = (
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

const read = (path: string) =>
  Effect.promise(() => readFile(path, "utf8").catch(() => ""));

const numbers = (path: string) =>
  read(path).pipe(
    Effect.map((text) => text.trim().split("\n").filter(Boolean).map(Number)),
  );

/** A process that still runs: it exists and is no zombie waiting for its parent. */
const running = (pid: number) => {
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
const settleFibers = Effect.forEach(
  Array.from({ length: 50 }),
  () => Effect.yieldNow,
  { discard: true },
);

/** Moves the test clock past a deadline once the fibers that wait on it have started waiting. */
const passTime = (duration: Duration.Input) =>
  settleFibers.pipe(Effect.andThen(TestClock.adjust(duration)));

/**
 * A real-time bound on an awaited event, so a missing one fails the test
 * rather than hanging it. The effect runs on the live clock: await a fiber or
 * a Deferred here, never the service itself.
 */
const withDeadline = <TValue, TError>(effect: Effect.Effect<TValue, TError>) =>
  TestClock.withLive(
    effect.pipe(
      Effect.timeoutOrElse({
        duration: "5 seconds",
        orElse: () => Effect.die("The awaited event never came."),
      }),
    ),
  );

const platform = NodeCrypto.layer;

describe("the sign-in link Claude Code prints", () => {
  it("is the manual-code authorize link on a Claude host", () => {
    expect(claudeSignInLink(`If the browser didn't open, visit: ${LINK}`)).toBe(
      LINK,
    );
    const console =
      "https://console.anthropic.com/oauth/authorize?code=true&redirect_uri=https://console.anthropic.com/oauth/code/callback";
    expect(claudeSignInLink(`see https://example.com/x then ${console}`)).toBe(
      new URL(console).href,
    );
  });

  it("ignores other hosts, credentials, ports, plain http, look-alikes and localhost callbacks", () => {
    const query =
      "?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback";
    [
      "Opening browser to sign in",
      `https://example.com/cai/oauth/authorize${query}`,
      `https://user@claude.com/cai/oauth/authorize${query}`,
      `https://claude.com:8443/cai/oauth/authorize${query}`,
      `http://claude.com/cai/oauth/authorize${query}`,
      `https://claude.com.example.com/cai/oauth/authorize${query}`,
      `https://evilclaude.com/cai/oauth/authorize${query}`,
      `https://anthropic.com/oauth/authorize${query}`,
      `https://claude.com/cai/oauth/token${query}`,
      "https://claude.com/cai/oauth/authorize?code=false&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Fcb",
      "https://claude.com/cai/oauth/authorize?code=true",
      "https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback",
      `https://claude.com/cai/oauth/authorize${query}&pad=${"x".repeat(2048)}`,
    ].forEach((line) => {
      expect(claudeSignInLink(line)).toBeUndefined();
    });
  });
});

describe("a Claude Code sign-in finished by a pasted code", () => {
  it.effect(
    "returns the link without opening a browser, in the account's own root and folder",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        expect(login.authUrl).toBe(LINK);
        expect(login.loginId).toMatch(/^login_[0-9a-f]{32}$/u);
        // The test clock starts at the epoch: the sign-in waits 15 minutes.
        expect(login.expiresAt).toBe("1970-01-01T00:15:00.000Z");
        const environment = (yield* read(join(made.records, "login.env")))
          .split("\n")
          .filter((line) => line.includes("="));
        expect(environment).toEqual(
          expect.arrayContaining([
            "BROWSER=true",
            `CLAUDE_CONFIG_DIR=${made.target.root}`,
            "DISABLE_AUTOUPDATER=1",
            `HOME=${made.home}`,
            "PATH=/usr/bin:/bin",
          ]),
        );
        // What Maia passed, and what the shell itself sets: nothing else.
        const allowed = new Set([
          "_",
          "BROWSER",
          "CLAUDE_CONFIG_DIR",
          "DISABLE_AUTOUPDATER",
          "HOME",
          "OLDPWD",
          "PATH",
          "PWD",
          "SHLVL",
        ]);
        expect(
          environment
            .map((line) => line.slice(0, line.indexOf("=")))
            .filter((key) => !allowed.has(key)),
        ).toEqual([]);
        expect(yield* read(join(made.records, "login.args"))).toBe(
          "auth login --claudeai\n",
        );
        expect(yield* read(join(made.records, "login.cwd"))).toBe(
          `${made.target.temporaryDirectory}\n`,
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "writes the code once and answers a retry in flight, and one after it, with the same result",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        const finish = logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(GOOD_CODE),
        );
        yield* Effect.all([finish, finish], { concurrency: "unbounded" });
        yield* finish;
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
        expect(yield* read(join(made.records, "status.autoupdater"))).toBe(
          "1\n",
        );
        // The status read runs under the manager as the same sign-in owner.
        expect(
          made.launches.map(({ arguments_, owner }) => ({ arguments_, owner })),
        ).toEqual([
          {
            arguments_: ["auth", "login", "--claudeai"],
            owner: {
              commandId: `connection.login.${login.loginId}`,
              kind: "claude-code-login",
            },
          },
          {
            arguments_: ["auth", "status", "--json"],
            owner: {
              commandId: `connection.login.${login.loginId}.status`,
              kind: "claude-code-login",
            },
          },
        ]);
        made.launches.forEach((launch) => {
          expect(validateProcessLaunch(launch)).toBeUndefined();
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "refuses a code for another sign-in or another account and keeps the waiting one",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        const failures = yield* Effect.all([
          Effect.flip(
            logins.complete(
              made.target.connectionId,
              "login_unknown",
              Redacted.make(GOOD_CODE),
            ),
          ),
          Effect.flip(
            logins.complete(
              "connection_other",
              login.loginId,
              Redacted.make(GOOD_CODE),
            ),
          ),
        ]);
        failures.forEach((failure) => {
          expect(failure.code).toBe("resource_not_found");
          expect(failure.message).not.toContain(GOOD_CODE);
        });
        expect(yield* read(join(made.records, "codes"))).toBe("");
        yield* logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(GOOD_CODE),
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "fails plainly when the CLI rejects the code or its status says signed out, without naming the code",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const failures = yield* Effect.forEach(
          ["wrong-code#state_value", SIGNED_OUT_CODE],
          (code) =>
            logins
              .start(made.target)
              .pipe(
                Effect.flatMap((login) =>
                  Effect.flip(
                    logins.complete(
                      made.target.connectionId,
                      login.loginId,
                      Redacted.make(code),
                    ),
                  ),
                ),
              ),
        );
        failures.forEach((failure) => {
          expect(failure).toMatchObject({
            code: "configuration_invalid",
            message:
              "Claude Code could not finish sign-in. Start sign-in again.",
          });
          expect(failure.message).not.toMatch(/wrong-code|signed-out/u);
        });
        expect(yield* read(join(made.records, "codes"))).toBe(
          `wrong-code#state_value\n${SIGNED_OUT_CODE}\n`,
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "fails closed when the CLI exits cleanly but its status cannot be read, and a retry gets the same answer",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        const finish = Effect.flip(
          logins.complete(
            made.target.connectionId,
            login.loginId,
            Redacted.make(UNREADABLE_CODE),
          ),
        );
        const unconfirmed = {
          code: "transport_failed",
          message:
            "Claude Code finished, but the Node could not confirm the sign-in. Check the account before you use it.",
        };
        expect(yield* finish).toMatchObject(unconfirmed);
        expect(yield* finish).toMatchObject(unconfirmed);
        expect(yield* read(join(made.records, "codes"))).toBe(
          `${UNREADABLE_CODE}\n`,
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("fails plainly when the CLI exits before it prints a link", () =>
    Effect.gen(function* () {
      const made = yield* fixture({ mode: "silent" });
      const logins = yield* serviceFor(made);
      const failure = yield* Effect.flip(logins.start(made.target));
      expect(failure).toMatchObject({
        code: "transport_failed",
        message:
          "Claude Code did not print a sign-in link. Start sign-in again.",
      });
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "says why the manager refused the CLI instead of blaming a missing link",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const refusal = makeNodeRuntimeError(
          "saturated",
          "The Node runs as many processes as it allows.",
        );
        const logins = yield* serviceFor(made, {
          manager: { ...made.manager, spawn: () => Effect.fail(refusal) },
        });
        const failure = yield* Effect.flip(logins.start(made.target));
        expect(failure).toMatchObject({
          code: "saturated",
          message: "The Node runs as many processes as it allows.",
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "runs the CLI under the process manager as the sign-in owner, which ends its whole tree when the Node's scope closes",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const login = yield* Effect.scoped(
          Effect.gen(function* () {
            const logins = yield* serviceFor(made);
            const started = yield* logins.start(made.target);
            expect(made.managed.processes.size).toBe(1);
            return started;
          }),
        );
        expect(made.launches).toHaveLength(1);
        made.launches.forEach((launch) => {
          expect(launch.owner).toEqual({
            commandId: `connection.login.${login.loginId}`,
            kind: "claude-code-login",
          });
          expect(launch.standardInput).toBe("pipe");
          expect(validateProcessLaunch(launch)).toBeUndefined();
        });
        expect(made.managed.processes.size).toBe(0);
        const pids = [
          ...(yield* numbers(join(made.records, "login.pid"))),
          ...(yield* numbers(join(made.records, "child.pid"))),
        ];
        expect(pids).toHaveLength(2);
        expect(pids.filter(running)).toEqual([]);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "refuses a code without its # part before the CLI sees it, and keeps waiting",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        const partial = yield* Effect.flip(
          logins.complete(
            made.target.connectionId,
            login.loginId,
            Redacted.make("good-code"),
          ),
        );
        expect(partial).toMatchObject({
          code: "configuration_invalid",
          message:
            "That is not the whole code: copy all of it, including the # in the middle. The sign-in still waits for it.",
        });
        expect(yield* read(join(made.records, "codes"))).toBe("");
        yield* logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(GOOD_CODE),
        );
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "ends an older sign-in's CLI before a newer one starts, says so to its code, and ends one on request",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const first = yield* logins.start(made.target);
        const second = yield* logins.start(made.target);
        const [firstPid] = yield* numbers(join(made.records, "login.pid"));
        expect(running(firstPid ?? 0)).toBe(false);
        expect(yield* read(join(made.records, "overlap"))).toBe("");
        const stale = yield* Effect.flip(
          logins.complete(
            made.target.connectionId,
            first.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        expect(stale).toMatchObject({
          code: "resource_not_found",
          message:
            "This sign-in was replaced by a newer sign-in. Use the newest link.",
        });
        yield* logins.complete(
          made.target.connectionId,
          second.loginId,
          Redacted.make(GOOD_CODE),
        );
        const third = yield* logins.start(made.target);
        yield* logins.end(made.target.connectionId, third.loginId);
        const ended = yield* Effect.flip(
          logins.complete(
            made.target.connectionId,
            third.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        expect(ended.code).toBe("resource_not_found");
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "keeps the waiting sign-in when a newer start cannot resolve the approved binary",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const revoked = makeNodeRuntimeError(
          "configuration_invalid",
          "The Claude Code approval was revoked.",
        );
        const approval = { revoked: false };
        const logins = yield* serviceFor(made, {
          resolveGate: Effect.suspend(() =>
            approval.revoked ? Effect.fail(revoked) : Effect.void,
          ),
        });
        const first = yield* logins.start(made.target);
        approval.revoked = true;
        expect(yield* Effect.flip(logins.start(made.target))).toBe(revoked);
        yield* logins.complete(
          made.target.connectionId,
          first.loginId,
          Redacted.make(GOOD_CODE),
        );
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "runs two starts of one account one after the other under its lock, so one CLI at a time owns the root",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        // Each start yields while it resolves the binary, so the other could run meanwhile.
        const logins = yield* serviceFor(made, { resolveGate: settleFibers });
        const start = logins.serialize(
          made.target.connectionId,
          logins.start(made.target),
        );
        yield* Effect.all([start, start], { concurrency: "unbounded" });
        const pids = yield* numbers(join(made.records, "login.pid"));
        expect(pids).toHaveLength(2);
        expect(pids.filter(running)).toHaveLength(1);
        expect(yield* read(join(made.records, "overlap"))).toBe("");
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});

describe("a Claude Code sign-in's deadlines", () => {
  it.effect("fails a start whose CLI never prints a link", () =>
    Effect.gen(function* () {
      const made = yield* fixture({ mode: "mute" });
      const logins = yield* serviceFor(made);
      const started = yield* Effect.forkChild(logins.start(made.target));
      yield* withDeadline(Deferred.await(made.events.spawned));
      yield* passTime("13 seconds");
      const failure = yield* withDeadline(Effect.flip(Fiber.join(started)));
      expect(failure).toMatchObject({
        code: "transport_failed",
        message:
          "Claude Code did not print a sign-in link. Start sign-in again.",
      });
      const pids = yield* numbers(join(made.records, "login.pid"));
      expect(pids.filter(running)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "ends the CLI of a start cut short while it waits for the link",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture({ mode: "mute" });
        const logins = yield* serviceFor(made);
        const started = yield* Effect.forkChild(logins.start(made.target));
        yield* withDeadline(Deferred.await(made.events.spawned));
        const pids = [...made.managed.processes.values()].map(({ pid }) => pid);
        expect(pids).toHaveLength(1);
        expect(pids.filter((pid) => pid !== undefined && running(pid))).toEqual(
          pids,
        );
        yield* settleFibers;
        yield* withDeadline(Fiber.interrupt(started));
        expect(pids.filter((pid) => pid !== undefined && running(pid))).toEqual(
          [],
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "fails closed when the status read outlasts its deadline after the CLI signed in",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture({ mode: "slowStatus" });
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        const finishing = yield* Effect.forkChild(
          logins.complete(
            made.target.connectionId,
            login.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        yield* withDeadline(Deferred.await(made.events.statusSpawned));
        yield* passTime("6 seconds");
        const failure = yield* withDeadline(Effect.flip(Fiber.join(finishing)));
        expect(failure).toMatchObject({
          code: "transport_failed",
          message:
            "Claude Code finished, but the Node could not confirm the sign-in. Check the account before you use it.",
        });
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("fails a completion whose CLI takes the code and never exits", () =>
    Effect.gen(function* () {
      const made = yield* fixture();
      const logins = yield* serviceFor(made);
      const login = yield* logins.start(made.target);
      const finishing = yield* Effect.forkChild(
        logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(HANGING_CODE),
        ),
      );
      yield* withDeadline(Deferred.await(made.events.inputClosed));
      yield* passTime("16 seconds");
      const failure = yield* withDeadline(Effect.flip(Fiber.join(finishing)));
      expect(failure).toMatchObject({
        code: "configuration_invalid",
        message: "Claude Code could not finish sign-in. Start sign-in again.",
      });
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("ends the CLI once the code's wait passes", () =>
    Effect.gen(function* () {
      const made = yield* fixture();
      const logins = yield* serviceFor(made);
      const login = yield* logins.start(made.target);
      yield* passTime(Duration.minutes(15));
      // A code that came in time would sign in; this one comes after the wait.
      // The completion runs on the test clock; a real-time deadline bounds the wait for it.
      const completing = yield* Effect.forkChild(
        logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(GOOD_CODE),
        ),
      );
      const late = yield* withDeadline(Effect.flip(Fiber.join(completing)));
      expect(late).toMatchObject({
        code: "configuration_invalid",
        message: "Claude Code could not finish sign-in. Start sign-in again.",
      });
      expect(yield* read(join(made.records, "codes"))).toBe("");
      const pids = yield* numbers(join(made.records, "login.pid"));
      expect(pids.filter(running)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});
