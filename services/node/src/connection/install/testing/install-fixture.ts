import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";

import type { ConnectionExecutor } from "@maiaos/protocol";
import { Effect, Option, Ref } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import {
  approveExecutable,
  type SystemSetupServices,
} from "../../system/index.js";
import { ACTOR, openSetup } from "../../testing/setup-services.js";
import {
  type VendorFakes,
  vendorFakes,
  writeFake,
} from "../../testing/vendor-fakes.js";
import type { HarnessChangeServices } from "../change.js";
import { confirmChange, previewChange } from "../change.js";
import type { HarnessInstallerService, NpmInstall } from "../npm.js";
import { makeChangeLock } from "../npm.js";
import type { ChangeKind } from "../plan.js";

export const CODEX: ConnectionExecutor = "codex-cli";
export const CLAUDE: ConnectionExecutor = "claude-code";
const NOW = new Date("2026-12-04T10:00:00.000Z");
export const daysAgo = (days: number) =>
  new Date(NOW.getTime() - days * 86_400_000).toISOString();
/** 0.160.0 is three weeks old; 0.161.0 is two days old, too new to install. */
export const RELEASES = {
  ["0.150.0"]: daysAgo(60),
  ["0.160.0"]: daysAgo(21),
  ["0.161.0"]: daysAgo(2),
  ["0.162.0-alpha.1"]: daysAgo(30),
  created: daysAgo(400),
};

export type InstallerFake = {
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

export const userPrefix = (fakes: VendorFakes) => join(fakes.home, ".local");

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
export const npmLayout = (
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
export const machine = (fake: InstallerFake = {}) =>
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

export const preview = (
  { services }: Machine,
  kind: ChangeKind,
  input: { readonly commandId: string; readonly executor: ConnectionExecutor },
) => previewChange(services, ACTOR, { kind, parameters: input });

/** Previews a Codex change and returns the confirmation it offers. */
export const change = (target: Machine, kind: ChangeKind, commandId: string) =>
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

export const confirm = (
  target: Machine,
  kind: ChangeKind,
  parameters: Parameters<typeof confirmChange>[2]["parameters"],
) => confirmChange(target.services, ACTOR, { kind, parameters });

export const refusal = <TValue>(
  effect: Effect.Effect<TValue, NodeRuntimeError>,
) => Effect.map(Effect.flip(effect), (error) => error.code);

/** What a failed install answers, and the receipt it leaves. */
export const failedInstall = (fake: InstallerFake) =>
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
