import { execFileSync } from "node:child_process";
import {
  chmod,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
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
/** A short folder on disk, not tmpfs, for a test home that needs ext4's reuse of a freed inode number. */
const DISK = "/var/tmp";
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

/** `fallback` when the error says the path is missing; any other failure fails the test. */
const whenMissing =
  <T>(fallback: T) =>
  (error: unknown): T => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return fallback;
    throw error;
  };

/** The profile's own `config.toml`: `absent` when missing, `a folder` when an empty folder holds the name, and what it holds otherwise. */
const readConfig = (profile: string) =>
  readFile(join(profile, "config.toml"), "utf8").catch(
    async (error: unknown) => {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "EISDIR"
      ))
        return whenMissing("absent")(error);
      const names = await readdir(join(profile, "config.toml"));
      return names.length === 0
        ? "a folder"
        : `a folder holding ${names.join(", ")}`;
    },
  );

/** Whether a path exists, without following a link. @param path */
const exists = (path: string) =>
  lstat(path).then(() => true, whenMissing(false));

/** The activation's drafts that are still there: the profile file's and the staged link's. */
const drafts = async (root: string, profile: string) => {
  const names = [
    join(profile, "config.toml.maia-new"),
    join(root, ".current.maia-new"),
  ];
  const left = await Promise.all(names.map((name) => exists(name)));
  return names
    .filter((_name, index) => left[index])
    .map((name) => basename(name));
};

/** Uploads, verifies and activates `plan`, answering Maia's refusal or `none`. */
const install = (plan: Effect.Success<typeof planFirstInstall>) =>
  withInstallLock({ ...plan.lock, root: plan.root }, (nonce) =>
    uploadRelease(plan, nonce).pipe(
      Effect.andThen(verifyRelease(plan, nonce)),
      Effect.andThen(activateRelease(plan, nonce)),
    ),
  ).pipe(
    Effect.match({
      onFailure: (error) => error.detail,
      onSuccess: () => "none",
    }),
  );

/**
 * A first install on a host of its own: a failed upload leaves the seed
 * manifest, `prepare` changes the root, then the install runs again and
 * activates the release. With `again`, another install of the same release
 * follows over what `again` leaves: a reinstall after a success, the first
 * install's retry after a refusal, whose refusal is then `first`. Answers
 * the last activation's refusal (`none` on success), whether `current`
 * names a release, whether systemd restarted the Node, the profile's own
 * file and the drafts left, and what `inspect` reads from the root last.
 * The test home goes in `homeRoot`, or in /tmp without one.
 */
const firstInstallIn =
  (homeRoot?: string) =>
  async (
    prepare: Prepare,
    again?: Prepare,
    inspect?: (root: string, profile: string) => Promise<unknown>,
  ) => {
    const fresh = await makeTestHome(
      homeRoot === undefined ? {} : { root: homeRoot },
    );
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
          const first = yield* install(plan);
          const refusal =
            again === undefined
              ? first
              : yield* Effect.gen(function* () {
                  yield* Effect.promise(() => again(root, profile));
                  const next = yield* planFirstInstall;
                  expect(next.mode).toBe(
                    first === "none" ? "reinstall" : "install",
                  );
                  return yield* install(next);
                });
          return yield* Effect.promise(async () => {
            const calls = await readFile(
              join(fresh.home, "systemctl.log"),
              "utf8",
            ).catch(whenMissing(""));
            return {
              config: await readConfig(profile),
              drafts: await drafts(root, profile),
              ...(again === undefined || first === "none" ? {} : { first }),
              ...(inspect === undefined
                ? {}
                : { inspected: await inspect(root, profile) }),
              refusal,
              restarted: calls.includes("restart"),
              switched: await exists(join(root, "current")),
            };
          });
        }),
      );
    } finally {
      // The unreadable-state cases leave a folder rm cannot list.
      await chmod(join(profile, "state"), 0o700).catch(() => false);
      await removeTestHome(fresh);
    }
  };

const firstInstallOver = firstInstallIn();

const UNREADABLE =
  "The profile's state folder could not be listed, so Maia cannot tell whether the profile is new; the release was not switched.";
const NOT_CREATED =
  "The new profile's config.toml could not be created; the release was not switched.";
const DRAFT_FOREIGN =
  "The profile's config.toml.maia-new is not a draft Maia can remove; move it away, then run the command again; the release was not switched.";
const NOT_FILE =
  "The profile's config.toml is not a regular file, so its Node could not read it; the release was not switched.";

/** A host whose `ln` cannot make a profile's `config.toml`, as on a file system without hard links. */
const FAILING_LN = `#!/bin/sh
for last; do :; done
case "$last" in */config.toml) exit 1 ;; esac
exec /bin/ln "$@"
`;

/** A host where a folder takes the name of a profile's `config.toml` right before the link, which then lands inside it. */
const FOLDER_FIRST_LN = `#!/bin/sh
for last; do :; done
case "$last" in */config.toml) mkdir "$last" ;; esac
exec /bin/ln "$@"
`;

/** Writes `script` as the test home's `command`, first on its PATH. */
const shimScript = async (root: string, command: string, script: string) => {
  const path = join(dirname(root), "bin", command);
  await writeFile(path, script);
  await chmod(path, 0o755);
};

/**
 * Runs `act` in the test home's `ls` and `ln`, once, when either runs while
 * the draft exists: the first command after the draft opens, so before any
 * identity check of the draft.
 */
const atDraft = async (root: string, profile: string, act: string) => {
  const shim = (command: string) =>
    shimScript(
      root,
      command,
      `#!/bin/sh
draft='${join(profile, "config.toml.maia-new")}'
if [ -e "$draft" ] && [ ! -e "\${0%/*}/draft.acted" ]; then
  : > "\${0%/*}/draft.acted"; ${act}
fi
exec /bin/${command} "$@"
`,
    );
  await shim("ln");
  await shim("ls");
};

/** Puts a file of its own at the draft's name, and with `mine` a `config.toml` too. */
const replaceDraft = (root: string, profile: string, { mine = false } = {}) =>
  atDraft(
    root,
    profile,
    `/bin/rm -f "$draft"; printf 'theirs\\n' > "$draft"${mine ? `; printf 'mine\\n' > "\${draft%.maia-new}"` : ""}`,
  );

/** The file at the draft's name, or `absent`. */
const draftText = (_root: string, profile: string) =>
  readFile(join(profile, "config.toml.maia-new"), "utf8").catch(
    whenMissing("absent"),
  );

/** Writes `script` as the test home's `ln`, first on its PATH. */
const shimLn = (root: string, script: string) => shimScript(root, "ln", script);

/**
 * A shim for `command`: written into the test home, it runs `change` on the
 * profile's `config.toml` (`$config`) when its arguments match `when` and
 * that name holds a regular file, then runs the real command.
 */
const shim =
  (command: string, when: string) => async (root: string, change: string) => {
    const path = join(dirname(root), "bin", command);
    await writeFile(
      path,
      `#!/bin/sh
config='${join(root, "profiles", PROFILE, "config.toml")}'
case "$*" in ${when}) if [ -f "$config" ] && [ ! -L "$config" ]; then ${change}; fi ;; esac
exec /bin/${command} "$@"
`,
    );
    await chmod(path, 0o755);
  };

/** Runs `change` at the helper unit's `mkdir`, past the file's first check. */
const shimMkdir = shim("mkdir", "*systemd/user*");

/** Runs `change` at the `sync` before the first link moves, past the file's last check. */
const shimSync = shim("sync", "*");

/** Runs `change` when the script stages the first link, past the file's last check. */
const shimStagedLink = shim("ln", "*-s*.current.maia-new*");

/** A host whose `rm` fails once to remove the profile file's draft after the script makes the file. */
const failDraftRemovalOnce = (root: string) =>
  shim("rm", "*config.toml.maia-new*")(
    root,
    `once='${join(dirname(root), "rm-failed-once")}'; [ -e "$once" ] || { : > "$once"; exit 1; }`,
  );

/** A file a previous attempt left at the profile's own name. */
const leftoverFile: Prepare = async (_root, profile) => {
  await mkdir(profile, { mode: 0o700, recursive: true });
  await writeFile(join(profile, "config.toml"), "");
};

const SETTINGS = '[log]\nlevel = "warn"\n';

/** A state folder the profile's user cannot list, holding a hidden file. */
const unlistableState: Prepare = async (_root, profile) => {
  await mkdir(join(profile, "state"), { mode: 0o700, recursive: true });
  await writeFile(join(profile, "state", ".history"), "");
  await chmod(join(profile, "state"), 0o111);
};

type Outcome = Awaited<ReturnType<typeof firstInstallOver>>;

/** A first install that switched and restarted, leaving `config`. */
const started = (config: string): Outcome => ({
  config,
  drafts: [],
  refusal: "none",
  restarted: true,
  switched: true,
});

/** A first install that refused before the switch, leaving `config`. */
const refused = (refusal: string, config = "absent"): Outcome => ({
  config,
  drafts: [],
  refusal,
  restarted: false,
  switched: false,
});

/** What a root may hold before a first install. */
const roots: readonly (readonly [string, Prepare, Outcome])[] = [
  ["nothing", () => Promise.resolve(), started("")],
  [
    "an interrupted first install's empty state folder",
    async (_root, profile) => {
      await mkdir(join(profile, "state"), { mode: 0o700, recursive: true });
    },
    started(""),
  ],
  [
    "a home config.toml whose settings the profile may be reading",
    async (root) => {
      await writeFile(
        join(root, "config.toml"),
        '[runtime]\nroot = "/srv/maia"\n',
      );
    },
    started("absent"),
  ],
  [
    "a profile that ran",
    async (_root, profile) => {
      await mkdir(join(profile, "state", "maia"), { recursive: true });
      await writeFile(join(profile, "state", "maia", "node.sqlite"), "");
    },
    started("absent"),
  ],
  [
    "the profile's own file, which is not valid TOML",
    async (_root, profile) => {
      await mkdir(profile, { mode: 0o700, recursive: true });
      await writeFile(join(profile, "config.toml"), "not toml [");
    },
    started("not toml ["),
  ],
  [
    "a state folder whose one entry is named by a newline",
    async (_root, profile) => {
      await mkdir(join(profile, "state"), { mode: 0o700, recursive: true });
      await writeFile(join(profile, "state", "\n"), "");
    },
    started("absent"),
  ],
  [
    "a state folder that cannot be listed, holding a hidden file",
    unlistableState,
    refused(UNREADABLE),
  ],
  [
    "a host where the file cannot be linked in",
    (root) => shimLn(root, FAILING_LN),
    refused(NOT_CREATED),
  ],
  [
    "a folder already at the file's name",
    async (_root, profile) => {
      await mkdir(join(profile, "config.toml"), { recursive: true });
    },
    refused(NOT_FILE, "a folder"),
  ],
  [
    "a host where a folder takes the file's name before the link",
    (root) => shimLn(root, FOLDER_FIRST_LN),
    refused(NOT_CREATED, "a folder"),
  ],
  [
    "a folder at the draft's name",
    async (_root, profile) => {
      await mkdir(join(profile, "config.toml.maia-new"), { recursive: true });
    },
    { ...refused(DRAFT_FOREIGN), drafts: ["config.toml.maia-new"] },
  ],
  [
    "a file with settings at the draft's name",
    async (_root, profile) => {
      await mkdir(profile, { recursive: true });
      await writeFile(join(profile, "config.toml.maia-new"), SETTINGS);
    },
    { ...refused(DRAFT_FOREIGN), drafts: ["config.toml.maia-new"] },
  ],
  [
    "a FIFO at the draft's name",
    async (_root, profile) => {
      await mkdir(profile, { recursive: true });
      execFileSync("mkfifo", [join(profile, "config.toml.maia-new")]);
    },
    { ...refused(DRAFT_FOREIGN), drafts: ["config.toml.maia-new"] },
  ],
  [
    "a host where the file goes away after it is made",
    (root) => shimMkdir(root, 'rm -f "$config"'),
    refused(NOT_CREATED),
  ],
  [
    "a host where a link to a file takes its name after it is made",
    (root) =>
      shimMkdir(
        root,
        'rm -f "$config"; : > "$config.other"; ln -s config.toml.other "$config"',
      ),
    refused(NOT_CREATED, ""),
  ],
  [
    "a file a previous attempt left, which goes away after its first check",
    async (root, profile) => {
      await leftoverFile(root, profile);
      await shimMkdir(root, 'rm -f "$config"');
    },
    refused(NOT_FILE),
  ],
  [
    "a file a previous attempt left, which a dangling link replaces after its first check",
    async (root, profile) => {
      await leftoverFile(root, profile);
      await shimMkdir(root, 'rm -f "$config"; ln -s missing "$config"');
    },
    refused(NOT_FILE),
  ],
  [
    "a host where the file goes away as the first link is synced",
    (root) => shimSync(root, 'rm -f "$config"'),
    refused(NOT_CREATED),
  ],
  [
    "a host where a dangling link takes the file's name as the first link is staged",
    (root) =>
      shimStagedLink(root, 'rm -f "$config"; /bin/ln -s missing "$config"'),
    refused(NOT_CREATED),
  ],
  [
    "a profile file with settings and a second name at the restart marker",
    async (_root, profile) => {
      await mkdir(profile, { mode: 0o700, recursive: true });
      await writeFile(join(profile, "config.toml"), SETTINGS);
      await link(
        join(profile, "config.toml"),
        join(profile, ".restart-pending"),
      );
    },
    started(SETTINGS),
  ],
];

const draftIdentity = async (profile: string) => {
  const draft = await lstat(join(profile, "config.toml.maia-new"));
  return { ino: draft.ino, size: draft.size };
};

describe("remote install and a named profile's config.toml", () => {
  it("a reinstall over a state folder that cannot be listed seeds nothing and succeeds, as an upgrade or a rollback would", async () => {
    expect(
      await firstInstallOver(
        () => Promise.resolve(),
        async (root, profile) => {
          await rm(join(profile, "config.toml"));
          await unlistableState(root, profile);
        },
      ),
    ).toEqual(started("absent"));
  });

  it("a retry after the draft could not be removed removes it and succeeds", async () => {
    expect(
      await firstInstallOver(
        (root) => failDraftRemovalOnce(root),
        () => Promise.resolve(),
      ),
    ).toEqual({ ...started(""), first: NOT_CREATED });
  });

  it("an empty file at the draft's name, with no file yet, refuses and keeps its inode and bytes", async () => {
    const seen: { before?: { ino: number; size: number } } = {};
    const outcome = await firstInstallOver(
      async (_root, profile) => {
        await mkdir(profile, { recursive: true });
        await writeFile(join(profile, "config.toml.maia-new"), "");
        seen.before = await draftIdentity(profile);
      },
      undefined,
      (_root, profile) => draftIdentity(profile),
    );
    expect(outcome).toEqual({
      ...refused(DRAFT_FOREIGN),
      drafts: ["config.toml.maia-new"],
      inspected: seen.before,
    });
  });

  it("probes the rename before the file is made, so nothing but the rename follows its last check", async () => {
    expect(
      await firstInstallOver((root) =>
        shim("mv", "--version")(root, 'rm -f "$config"'),
      ),
    ).toEqual(started(""));
  });

  it("a file put at the draft's name while the link is made is kept, and refuses", async () => {
    const outcome = await firstInstallOver(
      (root) =>
        shimScript(
          root,
          "ln",
          `#!/bin/sh
for last; do :; done
case "$*" in --version|*-s*) exec /bin/ln "$@" ;; esac
case "$last" in */config.toml) ;; *) exec /bin/ln "$@" ;; esac
/bin/ln "$@"; linked=$?
/bin/mv "$last.maia-new" "$last.aside"; printf 'theirs\\n' > "$last.maia-new"
exit $linked
`,
        ),
      undefined,
      (_root, profile) =>
        readFile(join(profile, "config.toml.maia-new"), "utf8").catch(
          whenMissing("absent"),
        ),
    );
    expect(outcome).toEqual({
      ...refused(DRAFT_FOREIGN, ""),
      drafts: ["config.toml.maia-new"],
      inspected: "theirs\n",
    });
  });

  it("on a disk file system, a file put at the draft's name after a failed link does not take the draft's inode number, and refuses", async () => {
    const outcome = await firstInstallIn(DISK)(
      (root) =>
        shimScript(
          root,
          "ln",
          // A file at config.toml first fails the link; the draft is then replaced.
          `#!/bin/sh
for last; do :; done
case "$1" in --version|-s) exec /bin/ln "$@" ;; esac
case "$last" in */config.toml) ;; *) exec /bin/ln "$@" ;; esac
printf 'mine\\n' > "$last"
/bin/ln "$@" 2>/dev/null; linked=$?
/bin/rm -f "$last.maia-new"; printf 'theirs\\n' > "$last.maia-new"
exit $linked
`,
        ),
      undefined,
      (_root, profile) =>
        readFile(join(profile, "config.toml.maia-new"), "utf8").catch(
          whenMissing("absent"),
        ),
    );
    expect(outcome).toEqual({
      ...refused(DRAFT_FOREIGN, "mine\n"),
      drafts: ["config.toml.maia-new"],
      inspected: "theirs\n",
    });
  });

  it("on a disk file system, a file put at the draft's name before its first identity check is kept, and refuses", async () => {
    expect(
      await firstInstallIn(DISK)(
        (root, profile) => replaceDraft(root, profile),
        undefined,
        draftText,
      ),
    ).toEqual({
      ...refused(DRAFT_FOREIGN),
      drafts: ["config.toml.maia-new"],
      inspected: "theirs\n",
    });
  });

  it("on a disk file system, a file put at the draft's name before its first identity check, with a config.toml made meanwhile, keeps both, and refuses", async () => {
    expect(
      await firstInstallIn(DISK)(
        (root, profile) => replaceDraft(root, profile, { mine: true }),
        undefined,
        draftText,
      ),
    ).toEqual({
      ...refused(DRAFT_FOREIGN, "mine\n"),
      drafts: ["config.toml.maia-new"],
      inspected: "theirs\n",
    });
  });

  it("on a disk file system, an activation killed while its draft is open leaves no config.toml and switches nothing", async () => {
    const { refusal, ...left } = await firstInstallIn(DISK)((root, profile) =>
      atDraft(root, profile, 'kill -9 "$PPID"'),
    );
    expect(left).toEqual({
      config: "absent",
      drafts: ["config.toml.maia-new"],
      restarted: false,
      switched: false,
    });
    expect(refusal).not.toBe("none");
  });

  it("on a disk file system, the run after an activation killed while its draft is open refuses with the draft's sentence and keeps it", async () => {
    const { first, ...left } = await firstInstallIn(DISK)(
      (root, profile) => atDraft(root, profile, 'kill -9 "$PPID"'),
      () => Promise.resolve(),
    );
    expect(left).toEqual({
      ...refused(DRAFT_FOREIGN),
      drafts: ["config.toml.maia-new"],
    });
    expect(first).not.toBe("none");
  });

  it("a profile the step skips still refuses a draft at the name and keeps it", async () => {
    expect(
      await firstInstallOver(async (root, profile) => {
        await writeFile(join(root, "config.toml"), SETTINGS);
        await mkdir(profile, { recursive: true });
        await writeFile(join(profile, "config.toml.maia-new"), SETTINGS);
      }),
    ).toEqual({
      ...refused(DRAFT_FOREIGN),
      drafts: ["config.toml.maia-new"],
    });
  });

  it("a staged link the refusal cannot remove still gives Maia's refusal", async () => {
    expect(
      await firstInstallOver(async (root) => {
        await shimStagedLink(root, 'rm -f "$config"');
        await shimScript(
          root,
          "rm",
          `#!/bin/sh
case "$*" in *.current.maia-new*) [ -L '${join(root, ".current.maia-new")}' ] && exit 1 ;; esac
exec /bin/rm "$@"
`,
        );
      }),
    ).toEqual({ ...refused(NOT_CREATED), drafts: [".current.maia-new"] });
  });

  it("a retry over a draft that is not the file's other name refuses and keeps both", async () => {
    expect(
      await firstInstallOver(
        (root) => failDraftRemovalOnce(root),
        async (_root, profile) => {
          await rm(join(profile, "config.toml.maia-new"));
          await writeFile(join(profile, "config.toml.maia-new"), SETTINGS);
        },
      ),
    ).toEqual({
      ...refused(DRAFT_FOREIGN, ""),
      drafts: ["config.toml.maia-new"],
      first: NOT_CREATED,
    });
  });

  it.each(roots)(
    "a first install over %s ends as expected",
    async (_name, prepare, expected) => {
      expect(await firstInstallOver(prepare)).toEqual(expected);
    },
  );
});
