import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  activateRelease,
  hashFile,
  probeHost,
  readAgentPackage,
  uploadFile,
  uploadRelease,
  verifyRelease,
  withInstallLock,
} from "../install/index.js";
import { supportedFacts } from "../testing/facts.js";
import {
  makeTestHome,
  removeTestHome,
  runLocal,
  type TestHome,
} from "../testing/host.js";

import { planInstall, renderUploadScript } from "./index.js";

vi.setConfig({ testTimeout: 120_000 });

const BIN = fileURLToPath(new URL("../../../dist/bin/", import.meta.url));
const BUNDLE = join(BIN, "maia-node.mjs");
const CLI = fileURLToPath(
  new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
);
const PROFILE = "dev-test";
const ROOT = { kind: "home", segments: [".maia"] } as const;

let helpers: TestHome;
let helper: string;
let tampered: string;
let maiaVersion: string;

beforeAll(async () => {
  helpers = await makeTestHome();
  helper = join(helpers.home, "helper-a");
  tampered = join(helpers.home, "helper-b");
  await writeFile(helper, "helper release A\n");
  await writeFile(tampered, "helper release B\n");
  const manifest = await readFile(join(BIN, "maia-node.release.json"), "utf8");
  maiaVersion = /"version": "([^"]+)"/u.exec(manifest)?.[1] ?? "";
});

afterAll(async () => {
  await removeTestHome(helpers);
});

const planFirstInstall = Effect.gen(function* () {
  const artifacts = yield* Effect.all({
    agent: readAgentPackage(BUNDLE),
    bundle: hashFile(BUNDLE),
    cli: hashFile(CLI),
    helper: hashFile(helper),
    main: hashFile(join(BIN, "maia-node-main.mjs")),
    runtime: hashFile(process.execPath),
  });
  const local = yield* probeHost({ profile: PROFILE, root: ROOT });
  const outcome = planInstall({
    artifacts: { ...artifacts, maiaVersion },
    facts: supportedFacts({
      home: local.home,
      root: local.root,
      rootState: local.rootState,
      runtimes: local.runtimes,
      ...(local.current === undefined ? {} : { current: local.current }),
      unit: local.unit,
      versions: local.versions,
      ...(local.manifest === undefined ? {} : { manifest: local.manifest }),
    }),
    request: { host: "local", keepReleases: 2, profile: PROFILE },
  });
  return outcome._tag === "Ready"
    ? outcome.plan
    : yield* Effect.die(new Error(JSON.stringify(outcome.blockers)));
});

/** A first install's upload that fails its digest, which leaves the seed manifest. */
const failFirstUpload = Effect.gen(function* () {
  const plan = yield* planFirstInstall;
  const file = plan.release.files[2];
  if (file === undefined) return yield* Effect.die(new Error("no helper"));
  yield* withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
    uploadFile(
      "Upload tampered",
      renderUploadScript({
        file,
        id: plan.release.id,
        kind: "versions",
        nonce,
        root: plan.root,
      }),
      tampered,
    ),
  ).pipe(Effect.flip);
});

type Prepare = (root: string, profile: string) => Promise<void>;

/**
 * The profile's own `config.toml` after a first install on a host of its
 * own: a failed upload leaves the seed manifest, `prepare` changes the
 * root, then the install runs again and starts the release. `absent` when
 * the install wrote none.
 */
const profileConfigAfter = async (prepare: Prepare) => {
  const fresh = await makeTestHome();
  const root = join(fresh.home, ".maia");
  const profile = join(root, "profiles", PROFILE);
  try {
    return await runLocal(
      fresh,
      Effect.gen(function* () {
        yield* failFirstUpload;
        yield* Effect.promise(() => prepare(root, profile));
        const plan = yield* planFirstInstall;
        expect(plan.mode).toBe("install");
        yield* withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
          uploadRelease(plan, nonce).pipe(
            Effect.andThen(verifyRelease(plan, nonce)),
            Effect.andThen(activateRelease(plan, nonce)),
          ),
        );
        return yield* Effect.promise(() =>
          readFile(join(profile, "config.toml"), "utf8").catch(() => "absent"),
        );
      }),
    );
  } finally {
    await removeTestHome(fresh);
  }
};

/** What a root may hold before a first install. */
const roots: readonly (readonly [string, Prepare, string])[] = [
  ["nothing", () => Promise.resolve(), ""],
  [
    "an interrupted first install's empty state folder",
    async (_root, profile) => {
      await mkdir(join(profile, "state"), { mode: 0o700, recursive: true });
    },
    "",
  ],
  [
    "a home config.toml whose settings the profile may be reading",
    async (root) => {
      await writeFile(
        join(root, "config.toml"),
        '[runtime]\nroot = "/srv/maia"\n',
      );
    },
    "absent",
  ],
  [
    "a profile that ran",
    async (_root, profile) => {
      await mkdir(join(profile, "state", "maia"), { recursive: true });
      await writeFile(join(profile, "state", "maia", "node.sqlite"), "");
    },
    "absent",
  ],
  [
    "the profile's own file, which is not valid TOML",
    async (_root, profile) => {
      await mkdir(profile, { mode: 0o700, recursive: true });
      await writeFile(join(profile, "config.toml"), "not toml [");
    },
    "not toml [",
  ],
];

describe("remote install and a named profile's config.toml", () => {
  it.each(roots)(
    "a first install over %s leaves the profile's file as expected",
    async (_name, prepare, expected) => {
      expect(await profileConfigAfter(prepare)).toBe(expected);
    },
  );
});
