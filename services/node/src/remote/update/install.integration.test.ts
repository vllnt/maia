import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Duration, Effect, Logger } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { installRemoteNode } from "../install/index.js";
import { platformLayer } from "../testing/host.js";
import { writeReleaseStage } from "../testing/release.js";

import { nodeProfile } from "./config/index.js";
import { NodeInstaller } from "./install.js";
import { liveOperations } from "./live.js";
import { contractAnswer } from "./run/index.js";

let stage: string;

beforeEach(async () => {
  stage = await mkdtemp(join(tmpdir(), "maia-live-"));
});

afterEach(async () => {
  await rm(stage, { force: true, recursive: true });
});

/** The Linux operations, whatever machine runs the test, with a pause flag no test sets. */
const LINUX = {
  pauseFiles: [join(tmpdir(), "maia-live-unpaused", "update-paused")],
  platform: "linux",
} as const;

/** The config file the operations come from; the web step alone reads it, and these tests run no web step. */
const CONFIG_FILE = "/unused/updater.json";

const TARGET = "1.0.0-canary.9";
/** The layout the running release rendered at its own install: the Node's unit alone. */
const SINGLE_UNIT = Object.fromEntries([["maia-node.service", "node unit\n"]]);
/** The layout the release the update installs renders: the Node's unit beside a helper unit. */
const WITH_HELPER = Object.fromEntries([
  ["maia-helpers.service", "helper unit\n"],
  ["maia-node.service", "node unit after the helper unit\n"],
]);

const writeUnits = async (
  at: string,
  units: Readonly<Record<string, string>>,
): Promise<void> => {
  await mkdir(join(at, "units"), { recursive: true });
  await Promise.all(
    Object.entries(units).map(([name, text]) =>
      writeFile(join(at, "units", name), text),
    ),
  );
};

/** A staged release whose `maia-node.mjs` runs `body` with the call's arguments in `args` and the host's root in `root`. */
const launcher = (body: string) => `import { writeFileSync } from "node:fs";
import { join } from "node:path";
const args = process.argv.slice(2);
const root = args[args.indexOf("--root") + 1];
const line = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
${body}
`;

describe("an update hands the install to the release it installs", () => {
  let root: string;

  beforeEach(async () => {
    root = join(stage, "host");
    await writeUnits(root, SINGLE_UNIT);
  });

  const unitsOnHost = async () => {
    const listed = await readdir(join(root, "units"));
    const names = listed.toSorted();
    const texts = await Promise.all(
      names.map((name) => readFile(join(root, "units", name), "utf8")),
    );
    return Object.fromEntries(names.map((name, index) => [name, texts[index]]));
  };

  /** The running release's own installer, which renders the single-unit layout. */
  const runningInstaller: typeof installRemoteNode = () =>
    Effect.promise(() => writeUnits(root, SINGLE_UNIT)).pipe(
      Effect.andThen(Effect.die("the running release installed")),
    );

  const RENDERS_WITH_HELPER = launcher(`line({ contract: 1 });
process.stderr.write("2026-11-25T10:00:00.000Z step=swap state=start\\n");
writeFileSync(
  join(root, "call.json"),
  JSON.stringify({ args, cache: process.env.NODE_DISABLE_COMPILE_CACHE ?? "on" }),
);
for (const [name, text] of Object.entries(${JSON.stringify(WITH_HELPER)})) {
  writeFileSync(join(root, "units", name), text);
}
line(${JSON.stringify({ ok: true, result: { command: "remote.install", pid: 7, ...contractAnswer(2, "target-1") } })});`);

  /** An answer of an install that went through, as the installer writes it. */
  const ANSWERED = `line(${JSON.stringify({ ok: true, result: { command: "remote.install", ...contractAnswer(0, "target-1") } })});`;

  const update = async (body: string, runtime?: string) => {
    const logged: string[] = [];
    const manifest = await writeReleaseStage(stage, TARGET, body);
    const target = {
      local: true,
      name: "a",
      root,
      ...(runtime === undefined ? {} : { runtime: join(stage, runtime) }),
    } as const;
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const operations = yield* liveOperations(
          {
            channel: "canary",
            nodes: [target],
          },
          CONFIG_FILE,
          LINUX,
        );
        return yield* operations.install(target, {
          idleWait: Duration.minutes(7),
          manifest,
          restartBusy: true,
          version: TARGET,
        });
      }).pipe(
        Effect.match({
          onFailure: ({ code, detail, message, remedy }) => ({
            code,
            detail,
            message,
            remedy,
          }),
          onSuccess: (installed) => installed,
        }),
        Effect.catchDefect((defect) => Effect.succeed({ defect })),
        Effect.provideService(NodeInstaller, runningInstaller),
        Effect.provide(
          Logger.layer([
            Logger.make(({ message }) => {
              logged.push([message].flat().map(String).join(" "));
            }),
          ]),
        ),
        Effect.provide(platformLayer),
      ),
    );
    return { logged, manifest, outcome };
  };

  it("leaves on the host the unit layout the installed release renders, not the running one's", async () => {
    const { logged, manifest, outcome } = await update(RENDERS_WITH_HELPER);

    expect(await unitsOnHost()).toStrictEqual(WITH_HELPER);
    expect(outcome).toStrictEqual({ busySessions: 2, instanceId: "target-1" });
    expect(logged).toContain("step=swap state=start");
    const call: unknown = JSON.parse(
      await readFile(join(root, "call.json"), "utf8"),
    );
    expect(call).toHaveProperty("cache", "1");
    expect(call).toHaveProperty("args", [
      "remote",
      "install",
      "--local",
      "--release",
      manifest,
      "--node-runtime",
      process.execPath,
      "--root",
      root,
      "--profile",
      nodeProfile({ local: true, name: "a" }),
      "--keep",
      "3",
      "--contract",
      "1",
      "--idle-wait",
      "7",
      "--restart-busy",
    ]);
  });

  it.each([
    ["it exits 0 without an answer", `line({ contract: 1 });`],
    [
      "the answer line is not JSON",
      `line({ contract: 1 });
process.stdout.write("not an answer\\n");`,
    ],
    [
      "a success names no process",
      `line({ contract: 1 });
line({ ok: true, result: { command: "remote.install", contract: 1 } });`,
    ],
    [
      "a failure carries a code outside the list",
      `line({ contract: 1 });
line({ error: { code: "made_up", message: "m" }, ok: false });`,
    ],
    [
      "it prints more than 1 MiB",
      `line({ contract: 1 });
process.stdout.write("x".repeat(2 * 1024 * 1024));`,
    ],
    [
      "a signal kills it",
      `line({ contract: 1 });
process.kill(process.pid, "SIGKILL");`,
    ],
    [
      "it prints two answer lines",
      `line({ contract: 1 });
ANSWERED
ANSWERED`,
    ],
    [
      "a success ends with exit code 1",
      `line({ contract: 1 });
ANSWERED
process.exitCode = 1;`,
    ],
  ])(
    "keeps the attempt open when %s after the contract line",
    async (_name, body) => {
      const { outcome } = await update(
        launcher(body.replaceAll("ANSWERED", ANSWERED)),
      );
      expect(outcome).toMatchObject({ code: "step_failed" });
    },
  );

  it.each([
    {
      body: `process.stderr.write("maia-node: Too many or too long arguments.\\n");
process.exitCode = 64;`,
      detail: "maia-node: Too many or too long arguments.",
      name: "a release from before the install contract refuses the call",
    },
    {
      body: `line({ contract: 2 });
line({ ok: true, result: { command: "remote.install", contract: 2, instanceId: "target-1" } });`,
      detail: undefined,
      name: "the installer answers in another contract",
    },
  ])(
    "fails before a unit changes and keeps the running release when $name",
    async ({ body, detail }) => {
      const { outcome } = await update(launcher(body));

      expect(await unitsOnHost()).toStrictEqual(SINGLE_UNIT);
      expect(outcome).toStrictEqual({
        code: "artifacts_invalid",
        detail,
        message: `The installer of ${TARGET} does not answer in install contract 1; nothing was changed and the running release stays.`,
        remedy: undefined,
      });
    },
  );

  it("fails before a unit changes when the target's installer cannot start", async () => {
    const { outcome } = await update(
      RENDERS_WITH_HELPER,
      "maia-process-host-linux-x64",
    );

    expect(await unitsOnHost()).toStrictEqual(SINGLE_UNIT);
    expect(outcome).toMatchObject({ code: "artifacts_invalid" });
    expect(JSON.stringify(outcome)).toContain(
      `Could not start the installer of ${TARGET} with ${join(stage, "maia-process-host-linux-x64")}, which must also run on this machine`,
    );
  });

  it.each([
    {
      body: `line({ contract: 1 });
line({ error: { code: "rolled_back", message: "The update rolled back." }, ok: false, remedy: "Look at the Node." });
process.exitCode = 75;`,
      expected: {
        code: "rolled_back",
        detail: undefined,
        message: "The update rolled back.",
        remedy: "Look at the Node.",
      },
      name: "hands on the failure the installer answers",
    },
    {
      body: `line({ contract: 1 });
line({ blockers: [{ code: "linger_disabled", message: "Lingering is off for the remote user.", remedy: "An administrator runs: sudo loginctl enable-linger 1001" }, { code: "a_later_code", message: "A later release checks this.\\u001b[2J" }], error: { code: "blocked", message: "--local cannot run a contained Maia Node." }, ok: false });
process.exitCode = 69;`,
      expected: {
        code: "blocked",
        detail:
          "linger_disabled: Lingering is off for the remote user. An administrator runs: sudo loginctl enable-linger 1001; a_later_code: A later release checks this.?[2J",
        message: "--local cannot run a contained Maia Node.",
        remedy: undefined,
      },
      name: "names each blocker of a host the installer refuses, with its remedy, and one this release does not know",
    },
    {
      body: `line({ contract: 1 });
process.stderr.write("2026-11-25T10:00:00.000Z step=swap state=start\\n");
process.exitCode = 1;`,
      expected: {
        code: "step_failed",
        detail: "step=swap state=start",
        message: `The installer of ${TARGET} ended (exit 1) without one answer in install contract 1; check the Node before the next update.`,
        remedy: undefined,
      },
      name: "keeps the attempt when the installer stops part way",
    },
  ])("$name", async ({ body, expected }) => {
    const { outcome } = await update(launcher(body));
    expect(outcome).toStrictEqual(expected);
  });
});
