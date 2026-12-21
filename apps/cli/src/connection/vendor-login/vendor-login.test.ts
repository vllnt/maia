import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";

import type { Connection } from "@maiaos/sdk";
import * as Effect from "effect/Effect";

import { UNSET_VARIABLE, withFakeVendors } from "../testing/vendor.js";

import {
  effectiveLoginOptions,
  hasLocalBrowser,
  headlessLoginHint,
  runVendorLogin,
  vendorLoginArguments,
} from "./vendor-login.js";

/** One environment variable, named as the operating system names it. */
const environment = (name: string, value: string): NodeJS.ProcessEnv =>
  Object.fromEntries([[name, value]]);

void test("a browser is local only outside SSH and, on Linux, with a display", () => {
  assert.equal(hasLocalBrowser({}, "darwin"), true);
  assert.equal(
    hasLocalBrowser(
      environment("SSH_CONNECTION", "1.2.3.4 5 6.7.8.9 22"),
      "darwin",
    ),
    false,
  );
  assert.equal(
    hasLocalBrowser(environment("SSH_TTY", "/dev/pts/0"), "linux"),
    false,
  );
  assert.equal(hasLocalBrowser({}, "linux"), false);
  assert.equal(hasLocalBrowser(environment("DISPLAY", ":0"), "linux"), true);
  assert.equal(
    hasLocalBrowser(environment("WAYLAND_DISPLAY", "wayland-0"), "freebsd"),
    true,
  );
  assert.equal(hasLocalBrowser({}, "win32"), true);
});

void test("headless sign-in switches Codex to its device code and explains Claude's paste-back", () => {
  assert.deepEqual(effectiveLoginOptions({ deviceCode: false }, false), {
    deviceCode: true,
  });
  assert.deepEqual(effectiveLoginOptions({ deviceCode: false }, true), {
    deviceCode: false,
  });
  assert.deepEqual(effectiveLoginOptions({ deviceCode: true }, true), {
    deviceCode: true,
  });
  assert.match(headlessLoginHint("claude-code"), /paste the code/u);
  assert.match(headlessLoginHint("codex-cli"), /enter the code/u);
});

void test("the vendor sign-in exits with the vendor's status, 1 after a signal, and fails when the vendor is missing", () =>
  withFakeVendors(
    { claudeConfigDirectory: "/claude", codexHome: "/codex" },
    async (vendors) => {
      const account = {
        configRoot: { kind: "system-default" },
        connectionId: "connection_01",
        createdAt: "2026-10-02T00:00:00.000Z",
        executor: "codex-cli",
        limitedUntil: JSON.parse("null") as null,
        maxConcurrentSessions: 1,
        name: "codex-1",
        revision: "1",
        schemaVersion: "maia.connection/v1",
        state: "enabled",
        updatedAt: "2026-10-02T00:00:00.000Z",
      } as const;
      const exitOf = (exit: string) => {
        vendors.setExit(exit);
        return Effect.runPromise(
          runVendorLogin(account, { deviceCode: true }).pipe(
            Effect.match({
              onFailure: () => "failed",
              onSuccess: String,
            }),
          ),
        );
      };
      assert.equal(await exitOf("3"), "3");
      assert.equal(await exitOf("signal"), "1");
      const claude = { ...account, executor: "claude-code" } as const;
      vendors.setExit("0");
      process.env.PATH = "/nonexistent";
      assert.equal(
        await Effect.runPromise(
          runVendorLogin(claude, { deviceCode: true }).pipe(
            Effect.match({ onFailure: () => "failed", onSuccess: String }),
          ),
        ),
        "failed",
      );
    },
  ));

const secretPath = "/Users/example/.maia/state/accounts/connection_01";
const connection = {
  configRoot: { kind: "maia-managed", path: secretPath },
  connectionId: "connection_01",
  createdAt: "2026-09-29T20:00:00.000Z",
  executor: "codex-cli",
  limitedUntil: JSON.parse("null") as null,
  maxConcurrentSessions: 2,
  name: "codex-acme",
  revision: "1",
  schemaVersion: "maia.connection/v1",
  state: "enabled",
  updatedAt: "2026-09-29T20:00:00.000Z",
} as const satisfies Connection;

void test("vendor environment sets or unsets exactly the account variable", () =>
  withFakeVendors(
    { claudeConfigDirectory: "/x", codexHome: "/Users/example/.codex" },
    async (vendors) => {
      const claude = {
        ...connection,
        executor: "claude-code",
      } as const satisfies Connection;
      const signIn = async (account: Connection) => {
        assert.equal(
          await Effect.runPromise(
            runVendorLogin(account, { deviceCode: true }),
          ),
          0,
        );
        return vendors.lastRun();
      };
      const runs = [
        await signIn(connection),
        await signIn({
          ...connection,
          configRoot: { kind: "system-default" },
        }),
        await signIn(claude),
      ];
      assert.deepEqual(
        runs.map((run) => [
          run.command,
          run.codexHome,
          run.claudeConfigDirectory,
        ]),
        [
          ["codex", secretPath, "/x"],
          ["codex", UNSET_VARIABLE, "/x"],
          ["claude", "/Users/example/.codex", secretPath],
        ],
      );
      assert.deepEqual(vendorLoginArguments(connection, { deviceCode: true }), [
        "login",
        "--device-auth",
      ]);
      assert.deepEqual(vendorLoginArguments(claude, { deviceCode: true }), [
        "auth",
        "login",
      ]);
      assert.deepEqual(
        runs.map((run) => run.arguments_),
        ["login --device-auth", "login --device-auth", "auth login"],
      );
    },
  ));
