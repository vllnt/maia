import assert from "node:assert/strict";
import test from "node:test";

import {
  CRASH_LIMIT,
  CRASH_WINDOW_MILLISECONDS,
  crashesWithin,
  DEFAULT_SECONDS,
  dependencyPaths,
  describeExit,
  emptyState,
  FollowUsageError,
  parseFollowArguments,
  parseReadyRecord,
  parseState,
  RELEASES_KEPT,
  releasesToRemove,
  shortName,
  sourceTreeIdentity,
} from "./rules.mjs";

const linux = { checkout: "/repo", platform: /** @type {const} */ ("linux") };
const darwin = { checkout: "/repo", platform: /** @type {const} */ ("darwin") };
const SHARED_TARGET = "/shared/cargo-target";

void test("defaults follow main, wait for the app to exit, and build per platform", () => {
  const options = parseFollowArguments([], linux);
  assert.equal(options.ref, "main");
  assert.equal(options.restart, "on-exit");
  assert.equal(options.intervalMilliseconds, DEFAULT_SECONDS.interval * 1000);
  assert.equal(
    options.readyTimeoutMilliseconds,
    DEFAULT_SECONDS.readyTimeout * 1000,
  );
  assert.equal(
    options.buildTimeoutMilliseconds,
    DEFAULT_SECONDS.buildTimeout * 1000,
  );
  assert.equal(options.once, false);
  assert.equal(options.retryBad, false);
  assert.equal(options.stopAfterMilliseconds, undefined);
  assert.equal(options.state, "/repo/.cache/dev/desktop-follow");
  assert.equal(
    options.app,
    "apps/desktop/src-tauri/target/release/maia-desktop",
  );
  assert.match(options.buildCommand, /build:native$/u);
  const mac = parseFollowArguments([], darwin);
  assert.equal(
    mac.app,
    "apps/desktop/src-tauri/target/release/bundle/macos/Maia.app",
  );
  assert.match(mac.buildCommand, /build:app$/u);
});

/** @param {{ checkout: string; platform: NodeJS.Platform }} defaults @param {string} target @param {ReadonlyArray<string>} [argv] */
const withTarget = (defaults, target, argv = []) =>
  parseFollowArguments(argv, {
    ...defaults,
    environment: { ["CARGO_TARGET_DIR"]: target },
  });

void test("looks for the app in the shared cargo target directory when one is set", () => {
  assert.equal(
    withTarget(linux, SHARED_TARGET).app,
    `${SHARED_TARGET}/release/maia-desktop`,
  );
  assert.equal(
    withTarget(darwin, SHARED_TARGET).app,
    `${SHARED_TARGET}/release/bundle/macos/Maia.app`,
  );
  assert.equal(
    withTarget(linux, "").app,
    parseFollowArguments([], linux).app,
    "an empty variable counts as unset",
  );
});

void test("an explicit --app wins over the shared target, and a relative target is refused", () => {
  assert.equal(
    withTarget(linux, SHARED_TARGET, ["--app", "out/app"]).app,
    "out/app",
  );
  assert.throws(
    () => withTarget(linux, "target"),
    (error) =>
      error instanceof FollowUsageError &&
      error.message.includes("CARGO_TARGET_DIR must be an absolute path"),
  );
});

void test("reads every option, with fractional seconds", () => {
  const argv = `--checkout /other --ref release/1 --state /s --interval 0.5
    --stop-after 30 --restart now --ready-timeout 5 --build-command make
    --app a/b --build-timeout 60 --once --retry-bad`;
  const options = parseFollowArguments(argv.split(/\s+/u), linux);
  assert.deepEqual(options, {
    app: "a/b",
    buildCommand: "make",
    buildTimeoutMilliseconds: 60_000,
    checkout: "/other",
    intervalMilliseconds: 500,
    once: true,
    readyTimeoutMilliseconds: 5000,
    ref: "release/1",
    restart: "now",
    retryBad: true,
    state: "/s",
    stopAfterMilliseconds: 30_000,
  });
});

void test("refuses options it does not understand", () => {
  const refused = [
    [["--bogus"], /Unknown option '--bogus'/u],
    [["--ref"], /argument missing/u],
    [["--ref", "--once"], /ambiguous/u],
    [["--once=yes"], /does not take an argument/u],
    [["main"], /Unexpected argument 'main'/u],
    [["--restart", "later"], /now or on-exit/u],
    [["--interval", "0"], /positive number of seconds/u],
    [["--ready-timeout", "soon"], /positive number of seconds/u],
    [["--ref", "a b"], /plain ref name/u],
  ];
  refused.forEach(([argv, message]) => {
    assert.throws(
      () => parseFollowArguments(/** @type {string[]} */ (argv), linux),
      (error) =>
        error instanceof FollowUsageError &&
        /** @type {RegExp} */ (message).test(error.message),
    );
  });
});

/** @param {string} name @param {string} field @param {...[string, string]} entries */
const links = (name, field, ...entries) => ({
  [field]: Object.fromEntries(entries),
  name,
});

/** Desktop needs shared, shared needs leaf, and leaf needs Desktop back. */
const WORKSPACE = new Map([
  ["apps/client", { name: "@f/client" }],
  [
    "apps/desktop",
    links(
      "@f/desktop",
      "dependencies",
      ["@f/shared", "workspace:*"],
      ["react", "1"],
    ),
  ],
  [
    "packages/leaf",
    links("@f/leaf", "dependencies", ["@f/desktop", "workspace:*"]),
  ],
  [
    "packages/shared",
    links("@f/shared", "devDependencies", ["@f/leaf", "workspace:^"]),
  ],
  ["packages/unrelated", { name: "@f/unrelated" }],
]);

void test("depends on workspace packages found through workspace: links", () => {
  assert.deepEqual(
    dependencyPaths((directory) => WORKSPACE.get(directory)),
    [
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "apps/client",
      "apps/desktop",
      "packages/leaf",
      "packages/shared",
    ],
  );
});

void test("names a source tree by a hash of its listing", () => {
  const first = sourceTreeIdentity("100644 blob a\tapps/client/a.ts\n");
  assert.match(first, /^[\da-f]{64}$/u);
  assert.equal(first, sourceTreeIdentity("100644 blob a\tapps/client/a.ts\n"));
  assert.notEqual(
    first,
    sourceTreeIdentity("100644 blob b\tapps/client/a.ts\n"),
  );
  assert.equal(shortName("0123456789abcdef0123"), "0123456789ab");
});

/** @param {Partial<import("./rules.mjs").Launch>} launch @returns {import("./rules.mjs").Launch} */
const launched = (launch) => ({
  commit: "c",
  pid: 1,
  startedAt: 0,
  tree: "T",
  ...launch,
});

void test("counts crashes of one build inside the crash window", () => {
  const now = 2 * CRASH_WINDOW_MILLISECONDS;
  const launches = [
    launched({ code: 1, exitedAt: now - CRASH_WINDOW_MILLISECONDS + 1 }),
    launched({ exitedAt: now - 1000, signal: "SIGSEGV" }),
    launched({ code: 1, exitedAt: now - CRASH_WINDOW_MILLISECONDS }),
    launched({ code: 1, exitedAt: now - 10, tree: "other" }),
    launched({ code: 0, exitedAt: now - 10, readyAt: 5 }),
    launched({ code: 1, exitedAt: now - 10, stopped: true }),
    launched({ exitedAt: now - 10, unknown: true }),
    launched({ code: 0, exitedAt: now - 10 }),
    launched({}),
  ];
  assert.equal(crashesWithin(launches, "T", now), CRASH_LIMIT);
  assert.equal(crashesWithin(launches, "other", now), 1);
  assert.equal(crashesWithin(launches, "none", now), 0);
});

void test("removes the oldest releases that nothing refers to", () => {
  const releases = Array.from({ length: RELEASES_KEPT + 3 }, (_, index) => {
    const name = String.fromCodePoint(97 + index);
    return { builtAt: index, commit: name, name, tree: name.toUpperCase() };
  });
  const names = releases.map(({ name }) => name);
  assert.deepEqual(
    releasesToRemove(releases, new Set(names.slice(-2))),
    names.slice(0, 1),
  );
  assert.deepEqual(
    releasesToRemove(releases, new Set(names.slice(0, 2))),
    names.slice(2, 3),
  );
  assert.deepEqual(
    releasesToRemove(releases, new Set(), RELEASES_KEPT + 2),
    names.slice(0, 1),
  );
  assert.deepEqual(
    releasesToRemove(releases.slice(0, RELEASES_KEPT), new Set()),
    [],
  );
});

void test("reads state and ready records, and refuses anything else", () => {
  assert.deepEqual(parseState(JSON.stringify(emptyState())), emptyState());
  assert.throws(
    () => parseState('{"version":2}'),
    /not a desktop-follow state/u,
  );
  assert.throws(() => parseState("[]"), /not a desktop-follow state/u);
  const record = { commit: "c", pid: 7, readyAt: 1, tree: "T" };
  assert.deepEqual(parseReadyRecord(JSON.stringify(record)), {
    commit: "c",
    pid: 7,
    tree: "T",
  });
  assert.equal(parseReadyRecord('{"commit":"c"}'), undefined);
  assert.equal(parseReadyRecord("7"), undefined);
  assert.throws(() => parseReadyRecord("{"), SyntaxError);
});

void test("describes how an app exited", () => {
  assert.equal(describeExit({ code: 1, signal: undefined }), "code 1");
  assert.equal(
    describeExit({ code: undefined, signal: "SIGKILL" }),
    "signal SIGKILL",
  );
});
