import { it } from "@effect/vitest";
import type { ConnectionExecutor } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { describe, expect } from "vitest";

import { ACTOR } from "../testing/setup-services.js";

import { confirmChange, previewChange } from "./change.js";
import { npmEnvironment, npmInstallArguments } from "./npm.js";
import type { ChangeKind } from "./plan.js";
import {
  change,
  CLAUDE,
  CODEX,
  confirm,
  daysAgo,
  failedInstall,
  type InstallerFake,
  machine,
  npmLayout,
  preview,
  refusal,
  RELEASES,
  userPrefix,
} from "./testing/install-fixture.js";

describe("harness install and update", () => {
  it.effect(
    "installs a missing CLI at the newest release a week old, approves it and replays the receipt",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        const { parameters, previewed } = yield* change(
          target,
          "install",
          "command_install",
        );
        expect(previewed).toMatchObject({
          method: "harness.install.preview",
          plan: {
            package: "@openai/codex",
            prefix: userPrefix(target.fakes),
            publishedAt: RELEASES["0.160.0"],
            version: "0.160.0",
          },
        });
        expect(previewed.state === "ready" && previewed.plan.command).toContain(
          "--registry https://registry.npmjs.org",
        );
        const confirmed = yield* confirm(target, "install", parameters);
        expect(confirmed).toMatchObject({
          approval: { method: "integration.apply.codex", state: "succeeded" },
          delivery: "new",
          installed: { version: "0.160.0" },
          receipt: { method: "harness.install.confirm", state: "succeeded" },
        });
        const again = yield* confirm(target, "install", parameters);
        expect(again.delivery).toBe("duplicate");
        expect(again.receipt).toEqual(confirmed.receipt);
        expect(yield* Ref.get(target.installs)).toEqual([
          {
            package: "@openai/codex",
            prefix: userPrefix(target.fakes),
            version: "0.160.0",
          },
        ]);
      }).pipe(Effect.scoped),
  );

  const blocked: readonly (readonly [
    string,
    InstallerFake,
    ChangeKind,
    ConnectionExecutor,
    readonly [string, string | undefined],
  ])[] = [
    [
      "an installed CLI",
      {},
      "install",
      CLAUDE,
      ["already-installed", undefined],
    ],
    [
      "a CLI installed another way",
      {},
      "update",
      CLAUDE,
      ["installed-another-way", "claude update"],
    ],
    ["a missing CLI", {}, "update", CODEX, ["not-installed", undefined]],
    ["no npm", { npm: false }, "install", CODEX, ["npm-missing", undefined]],
    [
      "no per-user bin folder",
      { pathDirectories: ["/usr/bin"] },
      "install",
      CODEX,
      ["not-on-node-path", undefined],
    ],
  ];

  blocked.forEach(([name, fake, kind, executor, expected]) => {
    it.effect(`says why there is nothing to confirm: ${name}`, () =>
      Effect.gen(function* () {
        const previewed = yield* preview(yield* machine(fake), kind, {
          commandId: "command_blocked",
          executor,
        });
        expect(
          previewed.state === "blocked"
            ? [previewed.reason, previewed.hint]
            : ["ready"],
        ).toEqual(expected);
      }).pipe(Effect.scoped),
    );
  });

  it.effect("says why there is nothing to confirm: no release a week old", () =>
    Effect.gen(function* () {
      const tooNew = yield* machine();
      yield* Ref.set(tooNew.releases, { ["0.161.0"]: daysAgo(2) });
      expect(
        yield* preview(tooNew, "install", {
          commandId: "command_too_new",
          executor: CODEX,
        }),
      ).toMatchObject({ reason: "no-eligible-version", state: "blocked" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "updates a CLI npm installed for this user, then has nothing newer",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0");
        const { parameters, previewed } = yield* change(
          target,
          "update",
          "command_update",
        );
        expect(previewed).toMatchObject({
          plan: { from: "0.150.0", version: "0.160.0" },
        });
        expect(yield* confirm(target, "update", parameters)).toMatchObject({
          installed: { version: "0.160.0" },
          receipt: { method: "harness.update.confirm" },
        });
        expect(
          yield* preview(target, "update", {
            commandId: "command_update_again",
            executor: CODEX,
          }),
        ).toMatchObject({ reason: "no-eligible-version", state: "blocked" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "refuses a confirmation once the eligible release changed, and installs nothing",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        const { parameters } = yield* change(
          target,
          "install",
          "command_moved",
        );
        yield* Ref.update(target.releases, (times) => ({
          ...times,
          ["0.160.5"]: daysAgo(10),
        }));
        expect(yield* refusal(confirm(target, "install", parameters))).toBe(
          "storage_conflict",
        );
        expect(yield* Ref.get(target.installs)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "records no receipt when npm fails or the CLI answers with another release",
    () =>
      Effect.gen(function* () {
        expect(yield* failedInstall({ fails: true })).toEqual([
          "outcome_unknown",
          undefined,
        ]);
        expect(yield* failedInstall({ answers: "0.150.0" })).toEqual([
          "outcome_unknown",
          undefined,
        ]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "refuses a confirmation whose mode differs from its preview's, so an unattended plan never installs with scripts",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0", CLAUDE);
        const parameters = { commandId: "command_mode", executor: CLAUDE };
        const previewed = yield* previewChange(target.services, ACTOR, {
          kind: "update",
          mode: "unattended",
          parameters,
        });
        if (previewed.state !== "ready")
          return yield* Effect.die(`blocked: ${previewed.reason}`);
        const { inputDigest, proof } = previewed;
        const code = yield* refusal(
          confirmChange(target.services, ACTOR, {
            kind: "update",
            parameters: { ...parameters, inputDigest, proof },
          }),
        );
        expect(code).toBe("storage_conflict");
        expect(yield* Ref.get(target.installs)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.live(
    "runs one change of a CLI at a time, so two confirmations run npm once",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<true>();
        const gate = yield* Deferred.make<true>();
        const target = yield* machine({
          before: Effect.andThen(
            Deferred.succeed(entered, true),
            Deferred.await(gate),
          ),
        });
        const person = yield* change(target, "install", "command_person");
        const automation = yield* change(target, "install", "command_auto");
        const first = yield* Effect.forkChild(
          confirm(target, "install", person.parameters),
        );
        yield* Deferred.await(entered);
        const second = yield* Effect.forkChild(
          refusal(confirm(target, "install", automation.parameters)),
        );
        yield* Effect.sleep("500 millis");
        yield* Deferred.succeed(gate, true);
        expect((yield* Fiber.join(first)).installed.version).toBe("0.160.0");
        expect(yield* Fiber.join(second)).toBe("storage_conflict");
        expect(yield* Ref.get(target.installs)).toHaveLength(1);
      }).pipe(Effect.scoped),
  );
});

describe("npm install arguments", () => {
  it("adds --ignore-scripts only to an unattended install", () => {
    const install = {
      package: "@openai/codex",
      prefix: "/home/user/.local",
      version: "0.160.0",
    };
    expect(npmInstallArguments(install)).not.toContain("--ignore-scripts");
    expect(
      npmInstallArguments({ ...install, ignoreScripts: true }).slice(-2),
    ).toEqual(["--ignore-scripts", "@openai/codex@0.160.0"]);
  });
});

describe("npm environment", () => {
  it("reads no npm config outside the empty home it gets", () => {
    const environment = npmEnvironment("/usr/bin:/bin", "/tmp/npm-home");
    const configs = Object.entries(environment).filter(([key]) =>
      key.endsWith("config"),
    );
    expect(Object.fromEntries(configs)).toEqual({
      ["npm_config_globalconfig"]: "/tmp/npm-home/npm-globalrc",
      ["npm_config_userconfig"]: "/tmp/npm-home/npmrc",
    });
  });
});
