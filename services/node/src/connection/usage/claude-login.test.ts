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
import type { Connection } from "@maiaos/protocol";
import { Effect, Layer, Redacted } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { describe, expect } from "vitest";

import { claudeSignInLink, makeClaudeLoginService } from "./claude-login.js";

const platform = Layer.merge(
  NodeChildProcessSpawner.layer.pipe(
    Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
  ),
  NodeCrypto.layer,
);

const LINK =
  "https://claude.com/cai/oauth/authorize?code=true&client_id=client&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s";
const GOOD_CODE = "good-code#state_value";

/**
 * A fake `claude`: `auth login` records its environment, arguments and
 * folder, prints what the real CLI prints and reads one line; the good code
 * marks the root signed in. `silent` exits before it prints a link.
 * `auth status --json` reports the mark.
 */
const fakeClaude = (records: string, mode: "silent" | "waits") =>
  [
    "#!/bin/sh",
    'if [ "$1 $2" = "auth login" ]; then',
    `  /usr/bin/env > '${records}/login.env'`,
    `  printf '%s\\n' "$*" > '${records}/login.args'`,
    `  printf '%s\\n' "$PWD" > '${records}/login.cwd'`,
    `  printf '%s\\n' "$$" > '${records}/login.pid'`,
    ...(mode === "silent" ? ["  exit 1"] : []),
    "  printf 'Opening browser to sign in\\n'",
    "  printf '%s\\n' 'Also try https://example.com/cai/oauth/authorize and https://user@claude.com/x'",
    `  printf '%s\\n' "If the browser didn't open, visit: ${LINK}"`,
    "  printf 'Paste code here if prompted > '",
    "  IFS= read -r code",
    `  printf '%s\\n' "$code" >> '${records}/codes'`,
    `  if [ "$code" = '${GOOD_CODE}' ]; then : > "$CLAUDE_CONFIG_DIR/signed-in"; printf 'Login successful.\\n'; exit 0; fi`,
    "  printf 'Invalid code\\n' >&2; exit 1",
    "fi",
    'if [ "$*" = "auth status --json" ]; then',
    '  if [ -f "$CLAUDE_CONFIG_DIR/signed-in" ]; then',
    `    printf '%s\\n' '{"loggedIn":true,"authMethod":"claude.ai"}'; exit 0`,
    "  fi",
    `  printf '%s\\n' '{"loggedIn":false}'; exit 1`,
    "fi",
    "exit 64",
    "",
  ].join("\n");

type Fixture = {
  readonly connection: Connection;
  readonly home: string;
  readonly records: string;
  readonly root: string;
  readonly temporary: string;
};

const nil = JSON.parse("null") as null;

const fixture = (mode: "silent" | "waits" = "waits") =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const base = await realpath(
        await mkdtemp(join(tmpdir(), "maia-claude-login-")),
      );
      const bin = join(base, "bin");
      const home = join(base, "home");
      const records = join(base, "records");
      const root = join(base, "root");
      const temporary = join(base, "tmp");
      await Promise.all(
        [bin, home, records, root, temporary].map((path) =>
          mkdir(path, { mode: 0o700 }),
        ),
      );
      await writeFile(join(bin, "claude"), fakeClaude(records, mode));
      await chmod(join(bin, "claude"), 0o755);
      const connection: Connection = {
        configRoot: { kind: "maia-managed", path: root },
        connectionId: "connection_claude",
        createdAt: "2026-12-01T00:00:00.000Z",
        executor: "claude-code",
        limitedUntil: nil,
        maxConcurrentSessions: 2,
        name: "claude-1",
        revision: "2",
        schemaVersion: "maia.connection/v1",
        state: "enabled",
        updatedAt: "2026-12-01T00:00:00.000Z",
      };
      return { base, bin, connection, home, records, root, temporary };
    }),
    (made) =>
      Effect.promise(() => rm(made.base, { force: true, recursive: true })),
  );

const serviceFor = (made: Fixture & { readonly bin: string }) =>
  Effect.gen(function* () {
    return makeClaudeLoginService({
      crypto: yield* SecureRandom.SecureRandom,
      environment: { ["HOME"]: made.home, ["PATH"]: "/usr/bin:/bin" },
      minutes: 15,
      resolveExecutable: () =>
        Effect.succeed({ executable: join(made.bin, "claude") }),
      scope: yield* Effect.scope,
      spawner: yield* ChildProcessSpawner,
    });
  });

const read = (path: string) =>
  Effect.promise(() => readFile(path, "utf8").catch(() => ""));

describe("the sign-in link Claude Code prints", () => {
  it("is the first https address on a Claude or Anthropic host", () => {
    expect(claudeSignInLink(`If the browser didn't open, visit: ${LINK}`)).toBe(
      LINK,
    );
    expect(
      claudeSignInLink(
        "see https://example.com/x then https://console.anthropic.com/oauth",
      ),
    ).toBe("https://console.anthropic.com/oauth");
    expect(claudeSignInLink("https://claude.ai/oauth/authorize")).toBe(
      "https://claude.ai/oauth/authorize",
    );
  });

  it("ignores other hosts, credentials, ports, plain http and look-alikes", () => {
    [
      "Opening browser to sign in",
      "https://example.com/cai/oauth/authorize",
      "https://user@claude.com/cai/oauth/authorize",
      "https://user:pass@claude.com/x",
      "https://claude.com:8443/x",
      "http://claude.com/x",
      "https://claude.com.example.com/x",
      "https://evilclaude.com/x",
      "https://anthropic.com.evil/x",
      `https://claude.com/${"x".repeat(2048)}`,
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
        const login = yield* logins.start(made.connection, made.temporary);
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
            `CLAUDE_CONFIG_DIR=${made.root}`,
            `HOME=${made.home}`,
            "PATH=/usr/bin:/bin",
          ]),
        );
        // What Maia passed, and what the shell itself sets: nothing else.
        const keys = environment.map((line) =>
          line.slice(0, line.indexOf("=")),
        );
        expect(
          keys.filter(
            (key) =>
              ![
                "_",
                "BROWSER",
                "CLAUDE_CONFIG_DIR",
                "HOME",
                "OLDPWD",
                "PATH",
                "PWD",
                "SHLVL",
              ].includes(key),
          ),
        ).toEqual([]);
        expect(yield* read(join(made.records, "login.args"))).toBe(
          "auth login --claudeai\n",
        );
        expect(yield* read(join(made.records, "login.cwd"))).toBe(
          `${made.temporary}\n`,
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
    "writes the code to the CLI once and succeeds when it reports the account signed in",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.connection, made.temporary);
        yield* logins.complete(
          made.connection,
          login.loginId,
          Redacted.make(GOOD_CODE),
        );
        expect(yield* read(join(made.records, "codes"))).toBe(`${GOOD_CODE}\n`);
        const again = yield* Effect.flip(
          logins.complete(
            made.connection,
            login.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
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
        const login = yield* logins.start(made.connection, made.temporary);
        const unknown = yield* Effect.flip(
          logins.complete(
            made.connection,
            "login_unknown",
            Redacted.make(GOOD_CODE),
          ),
        );
        const elsewhere = yield* Effect.flip(
          logins.complete(
            { ...made.connection, connectionId: "connection_other" },
            login.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        [unknown, elsewhere].forEach((failure) => {
          expect(failure.code).toBe("resource_not_found");
          expect(failure.message).not.toContain(GOOD_CODE);
        });
        expect(yield* read(join(made.records, "codes"))).toBe("");
        yield* logins.complete(
          made.connection,
          login.loginId,
          Redacted.make(GOOD_CODE),
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "fails plainly when the CLI rejects the code, without naming it",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const login = yield* logins.start(made.connection, made.temporary);
        const failure = yield* Effect.flip(
          logins.complete(
            made.connection,
            login.loginId,
            Redacted.make("wrong-code"),
          ),
        );
        expect(failure).toMatchObject({
          code: "configuration_invalid",
          message: "Claude Code could not finish sign-in. Start sign-in again.",
        });
        expect(failure.message).not.toContain("wrong-code");
        expect(yield* read(join(made.records, "codes"))).toBe("wrong-code\n");
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("fails plainly when the CLI exits before it prints a link", () =>
    Effect.gen(function* () {
      const made = yield* fixture("silent");
      const logins = yield* serviceFor(made);
      const failure = yield* Effect.flip(
        logins.start(made.connection, made.temporary),
      );
      expect(failure).toMatchObject({
        code: "transport_failed",
        message:
          "Claude Code did not print a sign-in link. Start sign-in again.",
      });
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect("ends a waiting CLI when the Node's scope closes", () =>
    Effect.gen(function* () {
      const made = yield* fixture();
      const pid = yield* Effect.scoped(
        Effect.gen(function* () {
          const logins = yield* serviceFor(made);
          yield* logins.start(made.connection, made.temporary);
          return Number(yield* read(join(made.records, "login.pid")));
        }),
      );
      expect(pid).toBeGreaterThan(1);
      expect(() => process.kill(pid, 0)).toThrow();
    }).pipe(Effect.scoped, Effect.provide(platform)),
  );

  it.effect(
    "ends an older waiting sign-in when the account starts another",
    () =>
      Effect.gen(function* () {
        const made = yield* fixture();
        const logins = yield* serviceFor(made);
        const first = yield* logins.start(made.connection, made.temporary);
        const second = yield* logins.start(made.connection, made.temporary);
        const stale = yield* Effect.flip(
          logins.complete(
            made.connection,
            first.loginId,
            Redacted.make(GOOD_CODE),
          ),
        );
        expect(stale.code).toBe("resource_not_found");
        yield* logins.complete(
          made.connection,
          second.loginId,
          Redacted.make(GOOD_CODE),
        );
      }).pipe(Effect.scoped, Effect.provide(platform)),
  );
});
