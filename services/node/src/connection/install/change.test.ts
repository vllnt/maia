import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import { it } from "@effect/vitest";
import type { ConnectionExecutor } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  approveExecutable,
  type SystemSetupServices,
} from "../system/index.js";
import { ACTOR, openSetup } from "../testing/setup-services.js";
import {
  type VendorFakes,
  vendorFakes,
  writeFake,
} from "../testing/vendor-fakes.js";

import { autoUpdatePass } from "./auto-update.js";
import type { HarnessChangeServices } from "./change.js";
import { confirmChange, previewChange } from "./change.js";
import type { HarnessInstallerService, NpmInstall } from "./npm.js";
import { makeChangeLock, npmEnvironment, npmInstallArguments } from "./npm.js";
import type { ChangeKind } from "./plan.js";

const CODEX: ConnectionExecutor = "codex-cli";
const CLAUDE: ConnectionExecutor = "claude-code";
const NOW = new Date("2026-12-04T10:00:00.000Z");
const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 86_400_000).toISOString();
/** 0.160.0 is three weeks old; 0.161.0 is two days old, too new to install. */
const RELEASES = {
  ["0.150.0"]: daysAgo(60),
  ["0.160.0"]: daysAgo(21),
  ["0.161.0"]: daysAgo(2),
  ["0.162.0-alpha.1"]: daysAgo(30),
  created: daysAgo(400),
};

type InstallerFake = {
  /** The release the installed CLI reports; the planned one when absent. */
  readonly answers?: string;
  /** Runs as npm starts, before it writes anything. */
  readonly before?: Effect.Effect<void>;
  readonly fails?: true;
  readonly npm?: false;
  readonly pathDirectories?: readonly string[];
};

type Machine = {
  readonly fakes: VendorFakes;
  readonly installs: Ref.Ref<readonly NpmInstall[]>;
  readonly releases: Ref.Ref<Readonly<Record<string, string>>>;
  readonly services: HarnessChangeServices;
  readonly setup: SystemSetupServices;
};

const userPrefix = (fakes: VendorFakes) => join(fakes.home, ".local");

/** Each CLI's binary, package folder and version banner. */
const PACKAGES = {
  ["claude-code"]: {
    binary: "claude",
    folder: ["@anthropic-ai", "claude-code"],
    version: (version: string) => `${version} (Claude Code)`,
  },
  ["codex-cli"]: {
    binary: "codex",
    folder: ["@openai", "codex"],
    version: (version: string) => `codex-cli ${version}`,
  },
} as const;

/** Lays a CLI's fake out as `npm install --global --prefix` does: a link in `bin` to the package. */
const npmLayout = (
  fakes: VendorFakes,
  version: string,
  executor: ConnectionExecutor = CODEX,
) =>
  Effect.gen(function* () {
    const {
      binary,
      folder,
      version: banner,
    } = PACKAGES[executor === CLAUDE ? "claude-code" : "codex-cli"];
    const target = yield* writeFake(fakes, binary, {
      directory: join(
        userPrefix(fakes),
        "lib",
        "node_modules",
        ...folder,
        "bin",
      ),
      state: "signed-in",
      version: banner(version),
    });
    yield* Effect.promise(async () => {
      const bin = join(userPrefix(fakes), "bin");
      await mkdir(bin, { recursive: true });
      await rm(join(bin, binary), { force: true });
      await symlink(target, join(bin, binary));
    });
  });

const fakeInstall =
  (
    fakes: VendorFakes,
    installs: Machine["installs"],
    fake: InstallerFake,
  ): HarnessInstallerService["install"] =>
  (input) =>
    Effect.andThen(
      fake.before ?? Effect.void,
      fake.fails === true
        ? Effect.fail(
            makeNodeRuntimeError("outcome_unknown", "npm could not install."),
          )
        : Effect.andThen(
            Ref.update(installs, (all) => [...all, input]),
            npmLayout(
              fakes,
              fake.answers ?? input.version,
              input.package === "@anthropic-ai/claude-code" ? CLAUDE : CODEX,
            ),
          ),
    );

const fakeInstaller = (
  fakes: VendorFakes,
  { installs, releases }: Pick<Machine, "installs" | "releases">,
  fake: InstallerFake,
): Effect.Effect<HarnessInstallerService> =>
  Effect.map(makeChangeLock, (exclusive) => ({
    exclusive,
    home: fakes.home,
    install: fakeInstall(fakes, installs, fake),
    npm: Effect.succeed(
      fake.npm === false ? Option.none() : Option.some("/usr/bin/npm"),
    ),
    pathDirectories: fake.pathDirectories ?? [
      join(userPrefix(fakes), "bin"),
      fakes.bin,
    ],
    realPath: (path) =>
      Effect.promise(() =>
        realpath(path).then(Option.some, () => Option.none<string>()),
      ),
    releaseTimes: () => Ref.get(releases),
    writable: () => Effect.succeed(true),
  }));

const changeServices = (
  setup: SystemSetupServices,
  installer: HarnessInstallerService,
): HarnessChangeServices => ({
  approve: (commandId, executor) =>
    approveExecutable(setup, commandId, executor),
  installer,
  now: Effect.succeed(NOW),
  previews: {
    claim: setup.database.systemSetup.claimPreview,
    issue: setup.database.systemSetup.issuePreview,
  },
  store: setup.database.harnessChange,
  vendorCli: setup.vendorCli,
});

/** A machine with Claude Code on the Node's PATH and no Codex yet. */
const machine = (fake: InstallerFake = {}) =>
  Effect.gen(function* () {
    const fakes = yield* vendorFakes;
    yield* writeFake(fakes, "claude", { state: "signed-in" });
    const setup = yield* openSetup(fakes, {
      path: `${join(userPrefix(fakes), "bin")}:${fakes.bin}`,
    });
    const installs = yield* Ref.make<readonly NpmInstall[]>([]);
    const releases =
      yield* Ref.make<Readonly<Record<string, string>>>(RELEASES);
    const installer = yield* fakeInstaller(fakes, { installs, releases }, fake);
    const result: Machine = {
      fakes,
      installs,
      releases,
      services: changeServices(setup, installer),
      setup,
    };
    return result;
  });

const preview = (
  { services }: Machine,
  kind: ChangeKind,
  input: { readonly commandId: string; readonly executor: ConnectionExecutor },
) => previewChange(services, ACTOR, { kind, parameters: input });

/** Previews a Codex change and returns the confirmation it offers. */
const change = (target: Machine, kind: ChangeKind, commandId: string) =>
  Effect.gen(function* () {
    const executor = CODEX;
    const previewed = yield* preview(target, kind, { commandId, executor });
    if (previewed.state !== "ready")
      return yield* Effect.die(`blocked: ${previewed.reason}`);
    const parameters = {
      commandId,
      executor,
      inputDigest: previewed.inputDigest,
      proof: previewed.proof,
    };
    return { parameters, previewed };
  });

const confirm = (
  target: Machine,
  kind: ChangeKind,
  parameters: Parameters<typeof confirmChange>[2]["parameters"],
) => confirmChange(target.services, ACTOR, { kind, parameters });

const refusal = <TValue>(effect: Effect.Effect<TValue, NodeRuntimeError>) =>
  Effect.map(Effect.flip(effect), (error) => error.code);

/** What a failed install answers, and the receipt it leaves. */
const failedInstall = (fake: InstallerFake) =>
  Effect.gen(function* () {
    const target = yield* machine(fake);
    const { parameters } = yield* change(target, "install", "command_fails");
    const code = yield* refusal(confirm(target, "install", parameters));
    const replay = yield* target.services.store.replay(ACTOR, {
      kind: "install",
      parameters,
    });
    return [code, replay];
  });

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

  it.effect(
    "updates on its own only under the auto policy, once per release",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0");
        const policy = yield* Ref.make("notify");
        const services = {
          ...target.services,
          upkeep: {
            state: (executor: ConnectionExecutor) =>
              Ref.get(policy).pipe(
                Effect.map((value) =>
                  executor === CODEX ? { policy: value } : undefined,
                ),
              ),
          },
        };
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "not-auto",
        ]);
        yield* Ref.set(policy, "auto");
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "updated",
        ]);
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "unchanged",
        ]);
        expect(yield* Ref.get(target.installs)).toEqual([
          {
            ignoreScripts: true,
            package: "@openai/codex",
            prefix: userPrefix(target.fakes),
            version: "0.160.0",
          },
        ]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "runs no install script unattended: a CLI that needs one keeps its update for a person, whose install runs it",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0", CLAUDE);
        const services = {
          ...target.services,
          upkeep: {
            state: (executor: ConnectionExecutor) =>
              Effect.succeed(
                executor === CLAUDE ? { policy: "auto" } : undefined,
              ),
          },
        };
        expect(yield* autoUpdatePass(services)).toEqual([
          "notified",
          "not-auto",
        ]);
        expect(yield* Ref.get(target.installs)).toEqual([]);
        const previewed = yield* preview(target, "update", {
          commandId: "command_person_update",
          executor: CLAUDE,
        });
        if (previewed.state !== "ready")
          return yield* Effect.die(`blocked: ${previewed.reason}`);
        expect(previewed.plan.command).not.toContain("--ignore-scripts");
        yield* confirmChange(target.services, ACTOR, {
          kind: "update",
          parameters: {
            commandId: "command_person_update",
            executor: CLAUDE,
            inputDigest: previewed.inputDigest,
            proof: previewed.proof,
          },
        });
        expect(yield* Ref.get(target.installs)).toEqual([
          {
            package: "@anthropic-ai/claude-code",
            prefix: userPrefix(target.fakes),
            version: "0.160.0",
          },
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

  it.effect(
    "updates again under a fresh command after the CLI went back to an older release",
    () =>
      Effect.gen(function* () {
        const target = yield* machine();
        yield* npmLayout(target.fakes, "0.150.0");
        const services = {
          ...target.services,
          upkeep: {
            state: (executor: ConnectionExecutor) =>
              Effect.succeed(
                executor === CODEX ? { policy: "auto" } : undefined,
              ),
          },
        };
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "updated",
        ]);
        yield* npmLayout(target.fakes, "0.150.0");
        yield* TestClock.adjust("6 hours");
        expect(yield* autoUpdatePass(services)).toEqual([
          "not-auto",
          "updated",
        ]);
        expect(yield* Ref.get(target.installs)).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect("leaves automatic updates off until the person turns them on", () =>
    Effect.gen(function* () {
      const target = yield* machine();
      const { parameters } = yield* change(target, "install", "command_on");
      yield* confirm(target, "install", parameters);
      yield* npmLayout(target.fakes, "0.150.0");
      expect(yield* target.setup.database.upkeep.state(CODEX)).toMatchObject({
        policy: "notify",
      });
      expect(
        yield* autoUpdatePass({
          ...target.services,
          upkeep: target.setup.database.upkeep,
        }),
      ).toEqual(["not-auto", "not-auto"]);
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
