import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { Effect, Layer, Redacted } from "effect";
import { describe, expect } from "vitest";

import {
  type ProcessResourceLaunchRequest,
  validateProcessLaunch,
} from "../../runtime/process/resource/contract/index.js";
import { makeTestProcessResourceManager } from "../../runtime/process/resource/index.js";

import { claudeSignInLink, makeClaudeLoginService } from "./claude-login.js";

const platform = Layer.merge(
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
  NodeCrypto.layer,
);

/** The shape claude 2.1.327 prints, with made-up values. */
const LINK =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=client&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Aprofile&state=s";
const GOOD_CODE = "good-code#state_value";
/** Exits 0 but leaves the account signed out. */
const SIGNED_OUT_CODE = "signed-out#state_value";
/** Exits 0 and signs in, but prints a status Maia cannot parse. */
const UNREADABLE_CODE = "unreadable#state_value";

/**
 * A fake `claude`: `auth login` records its environment, arguments and
 * folder, prints what the real CLI prints, a localhost link first, and reads
 * one line; the good code marks the root signed in. `silent` exits before it
 * prints a link. `auth status --json` reports the mark.
 */
const fakeClaude = (records: string, mode: "silent" | "waits") =>
  [
    "#!/bin/sh",
    'if [ "$1 $2" = "auth login" ]; then',
    `  /usr/bin/env > '${records}/login.env'`,
    `  printf '%s\\n' "$*" > '${records}/login.args'`,
    `  printf '%s\\n' "$PWD" > '${records}/login.cwd'`,
    `  printf '%s\\n' "$$" >> '${records}/login.pid'`,
    ...(mode === "silent" ? ["  exit 1"] : []),
    "  printf 'Opening browser to sign in\\n'",
    "  printf '%s\\n' 'Try https://claude.com/cai/oauth/authorize?code=true&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback'",
    `  printf '%s\\n' "If the browser didn't open, visit: ${LINK}"`,
    "  printf 'Paste code here if prompted > '",
    "  IFS= read -r code",
    "  sleep 0.2",
    `  printf '%s\\n' "$code" >> '${records}/codes'`,
    `  if [ "$code" = '${GOOD_CODE}' ]; then : > "$CLAUDE_CONFIG_DIR/signed-in"; exit 0; fi`,
    `  if [ "$code" = '${UNREADABLE_CODE}' ]; then : > "$CLAUDE_CONFIG_DIR/unreadable"; exit 0; fi`,
    `  if [ "$code" = '${SIGNED_OUT_CODE}' ]; then exit 0; fi`,
    "  printf 'Invalid code\\n' >&2; exit 1",
    "fi",
    'if [ "$*" = "auth status --json" ]; then',
    `  printf '%s\\n' "$DISABLE_AUTOUPDATER" > '${records}/status.autoupdater'`,
    "  if [ -f \"$CLAUDE_CONFIG_DIR/unreadable\" ]; then printf 'not json\\n'; exit 0; fi",
    '  if [ -f "$CLAUDE_CONFIG_DIR/signed-in" ]; then',
    `    printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0`,
    "  fi",
    `  printf '%s\\n' '{"loggedIn":false}'; exit 1`,
    "fi",
    "exit 64",
    "",
  ].join("\n");

const fixture = (mode: "silent" | "waits" = "waits") =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "maia-claude-login-")),
      );
      const [bin, home, records, root, temporaryDirectory] = [
        "bin",
        "home",
        "records",
        "root",
        "tmp",
      ].map((name) => join(base, name)) as [
        string,
        string,
        string,
        string,
        string,
      ];
      await Promise.all(
        [bin, home, records, root, temporaryDirectory].map((path) =>
          mkdir(path, { mode: 0o700 }),
        ),
      );
      await writeFile(join(bin, "claude"), fakeClaude(records, mode));
      await chmod(join(bin, "claude"), 0o755);
      const target = {
        connectionId: "connection_claude",
        root,
        temporaryDirectory,
      };
      // Every launch goes through the manager, which keeps each live tree.
      const managed = makeTestProcessResourceManager();
      const launches: ProcessResourceLaunchRequest[] = [];
      const manager = {
        ...managed.manager,
        spawn: (request: ProcessResourceLaunchRequest) => {
          launches.push(request);
          return managed.manager.spawn(request);
        },
      };
      return { base, bin, home, launches, managed, manager, records, target };
    }),
    (made) =>
      Effect.promise(() => rm(made.base, { force: true, recursive: true })),
  );

type Fixture = Effect.Success<ReturnType<typeof fixture>>;

const serviceFor = (made: Fixture) =>
  makeClaudeLoginService({
    environment: { ["HOME"]: made.home, ["PATH"]: "/usr/bin:/bin" },
    manager: made.manager,
    minutes: 15,
    resolveExecutable: () =>
      Effect.succeed({ executable: join(made.bin, "claude") }),
  });

const read = (path: string) =>
  Effect.promise(() => readFile(path, "utf8").catch(() => ""));

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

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
    "returns the link without opening a browser, in the account's own root",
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
        expect(
          yield* Effect.promise(() =>
            stat(join(made.home, ".claude")).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "writes the code once, answers a retry in flight with the same result, then takes no other",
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
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
        expect(yield* read(join(made.records, "status.autoupdater"))).toBe(
          "1\n",
        );
        const again = yield* Effect.flip(finish);
        expect(again).toMatchObject({
          code: "resource_not_found",
          message:
            "No Claude Code sign-in is waiting for this code. Start sign-in again.",
        });
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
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
    "keeps a sign-in the CLI finished when its status cannot be read",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.target);
        yield* logins.complete(
          made.target.connectionId,
          login.loginId,
          Redacted.make(UNREADABLE_CODE),
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("fails plainly when the CLI exits before it prints a link", () =>
    Effect.gen(function* () {
      const made = yield* fixture("silent");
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
    "runs the CLI under the process manager as the sign-in owner, which ends it when the Node's scope closes",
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
        const pid = Number(yield* read(join(made.records, "login.pid")));
        expect(pid).toBeGreaterThan(1);
        expect(running(pid)).toBe(false);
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
    "replaces an older waiting sign-in of the same account, and ends one on request",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const first = yield* logins.start(made.target);
        const second = yield* logins.start(made.target);
        const [firstPid] = (yield* read(join(made.records, "login.pid")))
          .trim()
          .split("\n")
          .map(Number);
        expect(running(firstPid ?? 0)).toBe(false);
        const stale = yield* Effect.flip(
          logins.complete(
            made.target.connectionId,
            first.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        expect(stale.code).toBe("resource_not_found");
        yield* logins.end(made.target.connectionId, first.loginId);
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
});
