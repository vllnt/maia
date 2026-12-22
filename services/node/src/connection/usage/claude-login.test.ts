import { join } from "node:path";

import { it } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { describe, expect } from "vitest";

import { validateProcessLaunch } from "../../runtime/process/resource/contract/index.js";

import { claudeSignInLink } from "./claude-login.js";
import {
  fixture,
  GOOD_CODE,
  LINK,
  platform,
  read,
  serviceFor,
  SIGNED_OUT_CODE,
  UNREADABLE_CODE,
} from "./testing/login-fixture.js";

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
});
