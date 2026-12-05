import { spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/**
 * The first-open check of a downloaded Maia Desktop disk image, as a
 * visitor's Mac sees it: copy the image with the quarantine mark a browser
 * sets, mount it, copy the app into a scratch Applications folder, check its
 * signature (an invalid one is what macOS calls "damaged"), clear the mark
 * the way the documented first-open step does, open the app, and wait until
 * its bundled Node answers through the CLI and its page reports ready. Then
 * quit, remove the service the app installed and everything it created.
 *
 * The app runs with a scratch `HOME`, so its Maia home, logs, data folder and
 * service definition stay in the scratch folder. The Node's state,
 * observability and runtime folders, and the app's web storage, live under
 * the real home or temporary folder, so the check refuses to start when any
 * of them exists or the service manager runs the profile, and deletes them at
 * the end: it never shares a Node or data with an app that runs here. Pass
 * `--profile <scratch name>` where the channel's own profile is in use.
 *
 * Usage: node scripts/release/desktop-smoke.mjs --dmg <path> [--profile <name>] [--timeout <seconds>]
 *
 * @typedef {Readonly<{ diskImage: string; profile?: string; timeoutSeconds: number }>} Options
 * @typedef {Readonly<{ channel: string; productName: string; identifier: string; profile: string; home: string }>} Channel
 * @typedef {{ app?: string; mount?: string; pid?: number; profile?: string; maiaHome?: string; environment?: NodeJS.ProcessEnv; launch?: Array<string>; launched?: boolean; dataFolder?: string; socket?: string; created: Array<string> }} Run
 */

const repositoryRoot = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const QUARANTINE = "com.apple.quarantine";
/** What the first app logs when a later launch wakes it (src-tauri/src/lib.rs). */
const WOKEN = "a later launch asked this window forward";
const PROFILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;

/** @param {ReadonlyArray<string>} argv @returns {Options} */
export const parseArguments = (argv) => {
  /** @param {string} flag */
  const value = (flag) => {
    const index = argv.indexOf(flag);
    return index < 0 ? undefined : argv[index + 1];
  };
  const diskImage = value("--dmg");
  const profile = value("--profile");
  const timeoutSeconds = Number(value("--timeout") ?? "300");
  if (!diskImage?.endsWith(".dmg")) {
    throw new Error("Pass the disk image: --dmg <path>.dmg");
  }
  if (profile !== undefined && !PROFILE_PATTERN.test(profile)) {
    throw new Error(`--profile '${profile}' is not a profile name.`);
  }
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 30) {
    throw new Error("--timeout takes whole seconds, at least 30.");
  }
  return {
    diskImage: resolve(diskImage),
    timeoutSeconds,
    ...(profile === undefined ? {} : { profile }),
  };
};

/**
 * The quarantine mark Safari sets on a download: flags, the time in hex and
 * the agent that downloaded it.
 * @param {number} seconds
 */
export const quarantineValue = (seconds) =>
  `0083;${Math.floor(seconds).toString(16)};Safari;`;

/**
 * The private folder name the Node gives a profile of this user, under its
 * state and observability roots.
 * @param {number} uid
 * @param {string} profile
 */
export const profileDirectoryName = (uid, profile) =>
  createHash("sha256")
    .update(`${String(uid)}:${profile}`)
    .digest("hex")
    .slice(0, 16);

/**
 * The socket a running app listens on for a later launch, in its temporary
 * folder: a digest of its data folder and profile, as
 * `apps/desktop/src-tauri/src/single_instance.rs` names it.
 * @param {string} dataDirectory
 * @param {string} profile
 */
export const wakeSocketName = (dataDirectory, profile) =>
  `maia-desktop-${createHash("sha256")
    .update(`${dataDirectory}\0${profile}\0`)
    .digest("hex")
    .slice(0, 16)}.sock`;

/** @param {string} identifier @returns {Channel} */
export const channelOf = (identifier) => {
  const table = /** @type {{ channels: ReadonlyArray<Channel> }} */ (
    /** @type {unknown} */ (
      JSON.parse(
        readFileSync(
          join(repositoryRoot, "apps/desktop/src-tauri/channels.json"),
          "utf8",
        ),
      )
    )
  );
  const channel = table.channels.find(
    (entry) => entry.identifier === identifier,
  );
  if (channel === undefined) {
    throw new Error(`The app's identifier ${identifier} names no channel.`);
  }
  return channel;
};

/**
 * @param {string} command
 * @param {ReadonlyArray<string>} arguments_
 * @param {{ environment?: NodeJS.ProcessEnv; allowFailure?: boolean }} [options]
 */
const run = (command, arguments_, options = {}) => {
  const result = spawnSync(command, arguments_, {
    encoding: "utf8",
    env: options.environment ?? process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  const output = `${result.stdout}${result.stderr}`.trim();
  if (result.status !== 0 && options.allowFailure !== true) {
    throw new Error(
      `${command} ${arguments_.join(" ")}: ${output.slice(-2000)}`,
    );
  }
  return { ok: result.status === 0, output };
};

/** @param {string} step @param {string} detail */
const report = (step, detail) => {
  console.log(`desktop-smoke: ${step}: ${detail}`);
};

/**
 * Polls `check` every second until it answers or `seconds` pass.
 * @template T
 * @param {() => T | undefined} check
 * @param {number} seconds
 * @returns {Promise<T | undefined>}
 */
const waitFor = async (check, seconds) => {
  const answer = check();
  if (answer !== undefined || seconds <= 0) return answer;
  await delay(1000);
  return waitFor(check, seconds - 1);
};

/** Copies the image with a browser's quarantine mark and mounts it. @param {Options} options @param {string} work @param {Run} state */
const mountQuarantined = (options, work, state) => {
  const copy = join(work, basename(options.diskImage));
  copyFileSync(options.diskImage, copy);
  run("xattr", ["-w", QUARANTINE, quarantineValue(Date.now() / 1000), copy]);
  const mount = join(work, "mount");
  mkdirSync(mount);
  run("hdiutil", [
    "attach",
    "-nobrowse",
    "-readonly",
    "-noautoopen",
    "-mountpoint",
    mount,
    copy,
  ]);
  state.mount = mount;
  const apps = readdirSync(mount).filter((name) => name.endsWith(".app"));
  if (apps.length !== 1) {
    throw new Error(`The image holds ${String(apps.length)} apps, not one.`);
  }
  report("mounted", `${apps[0] ?? ""} from a quarantined copy`);
  return join(mount, apps[0] ?? "");
};

/** Installs the app as a visitor does, checks its signature and clears the mark. @param {string} source @param {string} work @param {Run} state */
const installApp = (source, work, state) => {
  const app = join(work, "Applications", basename(source));
  mkdirSync(dirname(app));
  run("ditto", [source, app]);
  run("xattr", ["-w", QUARANTINE, quarantineValue(Date.now() / 1000), app]);
  state.app = app;
  run("codesign", ["--verify", "--deep", "--strict", app]);
  report("signature", "valid (ad hoc); macOS will not call it damaged");
  const assessment = run("spctl", ["--assess", "--type", "execute", app], {
    allowFailure: true,
  });
  report(
    "gatekeeper",
    assessment.ok
      ? "accepted"
      : `refused as expected for an unsigned app: ${assessment.output}`,
  );
  run("xattr", ["-dr", QUARANTINE, app]);
  report(
    "first-open",
    "cleared the quarantine mark, the documented first-open step",
  );
  return app;
};

/** @param {string} app @param {string} key */
const bundleValue = (app, key) =>
  run("plutil", ["-extract", key, "raw", join(app, "Contents/Info.plist")])
    .output;

/** The app's channel, by its bundle identifier; its name must be the channel's. @param {string} app */
const channelOfApp = (app) => {
  const channel = channelOf(bundleValue(app, "CFBundleIdentifier"));
  const names = [basename(app, ".app"), bundleValue(app, "CFBundleName")];
  if (names.some((name) => name !== channel.productName)) {
    throw new Error(
      `The ${channel.channel} app is named ${names.join(" / ")}, not ${channel.productName}.`,
    );
  }
  report("identity", `${channel.productName}, ${channel.identifier}`);
  return channel;
};

/** The folders outside the scratch home a run writes: the Node's, keyed by profile, and the app's web storage, keyed by identifier. @param {Channel} channel @param {string} profile */
const realHomeFolders = (channel, profile) => {
  const uid = process.getuid?.() ?? 0;
  const support = join(homedir(), "Library/Application Support/Maia");
  const name = profileDirectoryName(uid, profile);
  const temporary = run("getconf", ["DARWIN_USER_TEMP_DIR"]).output;
  return {
    node: [
      join(support, "state", name),
      join(support, "observability", name),
      join(temporary, `maia-${String(uid)}`, name),
    ],
    web: ["WebKit", "Caches", "HTTPStorages"].map((library) =>
      join(homedir(), "Library", library, channel.identifier),
    ),
  };
};

/** Refuses to share a folder an app or Node of this Mac already uses. @param {{ node: ReadonlyArray<string>; web: ReadonlyArray<string> }} folders */
const refuseUsedFolders = (folders) => {
  const node = folders.node.filter((path) => existsSync(path));
  if (node.length > 0) {
    throw new Error(
      `A Node of this profile keeps ${node.join(", ")}; pass --profile <scratch name>.`,
    );
  }
  const web = folders.web.filter((path) => existsSync(path));
  if (web.length > 0) {
    throw new Error(
      `An app of this channel keeps its web storage in ${web.join(", ")}; run the check on a Mac where this channel never ran.`,
    );
  }
};

/** @param {string} profile */
const refuseLoadedService = (profile) => {
  const label = `gui/${String(process.getuid?.() ?? 0)}/dev.maia.node.${profile}`;
  if (run("launchctl", ["print", label], { allowFailure: true }).ok) {
    throw new Error(
      `A service of profile '${profile}' is loaded; pass --profile <scratch name>.`,
    );
  }
};

/**
 * The environment `open` passes on to the app: this one without any Maia
 * setting, as on a visitor's Mac, so the app picks its channel's own
 * profile and home, the ones the run checked.
 */
const visitorEnvironment = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("MAIA_")),
  );

/** Opens the app as LaunchServices does and waits for its page's ready record. @param {Options} options @param {Run} state @param {string} work */
const openApp = async (options, state, work) => {
  const ready = join(work, "ready.json");
  const environment = [
    `HOME=${join(work, "home")}`,
    `MAIA_DESKTOP_READY_FILE=${ready}`,
    ...(options.profile === undefined
      ? []
      : [`MAIA_PROFILE=${options.profile}`]),
  ].flatMap((pair) => ["--env", pair]);
  state.launch = ["-n", "-g", ...environment, state.app ?? ""];
  state.launched = true;
  run("open", state.launch, { environment: visitorEnvironment() });
  const record = await waitFor(
    () =>
      existsSync(ready)
        ? /** @type {{ pid: number }} */ (
            /** @type {unknown} */ (JSON.parse(readFileSync(ready, "utf8")))
          )
        : undefined,
    options.timeoutSeconds,
  );
  if (record === undefined)
    throw new Error("The app's page never reported ready.");
  state.pid = record.pid;
  report("ui", `the page reported ready (app pid ${String(record.pid)})`);
};

/** Asks the bundled Node for its status through the CLI the app installed. @param {Options} options @param {Run} state */
const checkNode = async (options, state) => {
  const cli = join(state.maiaHome ?? "", "bin/maia");
  const status = await waitFor(() => {
    if (!existsSync(cli)) return;
    const answer = run(
      cli,
      ["--profile", state.profile ?? "", "--json", "node", "status"],
      {
        allowFailure: true,
        environment: state.environment,
      },
    );
    return answer.ok && answer.output.includes('"ready"')
      ? answer.output
      : undefined;
  }, options.timeoutSeconds);
  if (status === undefined)
    throw new Error("The bundled Node never answered ready.");
  report("node", `ready through ${cli}`);
  const version = run(cli, ["version"], { environment: state.environment });
  report("cli", version.output.split("\n")[0] ?? "");
};

/** The app's own processes, by the executable inside the scratch copy. @param {Run} state */
const appProcesses = (state) =>
  run("pgrep", ["-f", join(state.app ?? "", "Contents/MacOS/")], {
    allowFailure: true,
  })
    .output.split("\n")
    .filter((line) => line.trim() !== "");

/** The running app keeps its own data folder, named by its identifier, and its wake socket. @param {Run} state */
const checkOwnFolders = (state) => {
  if (!existsSync(state.dataFolder ?? "")) {
    throw new Error(
      `The app keeps no data folder at ${state.dataFolder ?? ""}.`,
    );
  }
  report("data-folder", `its own, ${basename(state.dataFolder ?? "")}`);
  if (!existsSync(state.socket ?? "")) {
    throw new Error(`The first app listens on no ${state.socket ?? ""}.`);
  }
};

/** Opens the same app again: it must bring the first window forward and exit, never stay as a second copy. @param {Run} state */
const checkSingleInstance = async (state) => {
  run("open", state.launch ?? [], { environment: visitorEnvironment() });
  await delay(5000);
  const running = appProcesses(state);
  if (running.length !== 1 || running[0] !== String(state.pid)) {
    throw new Error(
      `A second launch left ${String(running.length)} app processes: ${running.join(", ")}.`,
    );
  }
  report(
    "single-instance",
    `a second launch exited; only pid ${String(state.pid)} runs`,
  );
  checkOwnFolders(state);
  const woken = await waitFor(
    () =>
      setupLog(state).some((line) => line.includes(WOKEN)) ? true : undefined,
    10,
  );
  if (woken === undefined) {
    throw new Error(
      "The first app never logged that the second launch woke it.",
    );
  }
  report("wake", "the first app heard the second launch and came forward");
};

/** The shell's setup log lines, without their timestamps. @param {Run} state */
const setupLog = (state) => {
  const log = join(
    state.environment?.HOME ?? "",
    "Library/Logs/Maia",
    `desktop-${state.profile ?? ""}.log`,
  );
  return existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((line) => line.trim() !== "")
        .map((line) => line.replace(/^\d+ /u, ""))
    : [];
};

/** Prints the setup log, so a failed run says how far setup got. @param {Run} state */
const printSetupLog = (state) => {
  setupLog(state).forEach((line) => {
    report("setup-log", line);
  });
};

/** Quits the app: TERM, then KILL after 20 seconds. @param {Run} state */
const quitApp = async (state) => {
  if (state.pid !== undefined) {
    run("kill", ["-TERM", String(state.pid)], { allowFailure: true });
    await waitFor(
      () =>
        run("kill", ["-0", String(state.pid)], { allowFailure: true }).ok
          ? undefined
          : true,
      20,
    );
    run("kill", ["-KILL", String(state.pid)], { allowFailure: true });
  }
};

/**
 * Removes the service the app installed. The run opens the app after it
 * refuses a loaded service of its profile, so once it opened the app a
 * service loaded now is the run's own; before that, it touches none.
 * @param {Run} state
 * @returns {boolean} whether no service of the run stays loaded
 */
const removeService = (state) => {
  if (state.launched !== true || state.profile === undefined) return true;
  const label = `gui/${String(process.getuid?.() ?? 0)}/dev.maia.node.${state.profile}`;
  const launcher = join(state.maiaHome ?? "", "bin/maia-node");
  if (existsSync(launcher)) {
    const removed = run(
      launcher,
      ["service", "remove", "--profile", state.profile, "--yes", "--json"],
      { allowFailure: true, environment: state.environment },
    );
    if (!removed.ok) report("service", `remove failed: ${removed.output}`);
  }
  if (run("launchctl", ["print", label], { allowFailure: true }).ok) {
    run("launchctl", ["bootout", label], { allowFailure: true });
  }
  return !run("launchctl", ["print", label], { allowFailure: true }).ok;
};

/** Deletes what the run created, the real home's folders first; one failure stops no other. @param {Run} state */
const deleteCreated = (state) => {
  [...state.created].reverse().forEach((path) => {
    try {
      rmSync(path, { force: true, recursive: true });
    } catch (error) {
      report("cleanup", `could not delete ${path}: ${String(error)}`);
    }
  });
};

/** Quits the app and removes everything the run created. @param {Run} state @returns {Promise<boolean>} whether nothing of the run stays */
const cleanUp = async (state) => {
  printSetupLog(state);
  await quitApp(state);
  const serviceGone = removeService(state);
  if (
    state.mount !== undefined &&
    !run("hdiutil", ["detach", "-force", state.mount], { allowFailure: true })
      .ok
  ) {
    report("image", `could not detach ${state.mount}`);
  }
  if (state.app !== undefined) {
    run(
      "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
      ["-u", state.app],
      { allowFailure: true },
    );
  }
  deleteCreated(state);
  const left = [
    ...(serviceGone ? [] : [`service dev.maia.node.${state.profile ?? ""}`]),
    ...state.created.filter((path) => existsSync(path)),
  ];
  if (left.length > 0) report("cleanup", `left behind: ${left.join(", ")}`);
  return left.length === 0;
};

/** Points the run at the channel's scratch home and profile. @param {Options} options @param {Run} state @param {{ channel: Channel; work: string }} where */
const prepareHome = (options, state, { channel, work }) => {
  const profile = options.profile ?? channel.profile;
  refuseLoadedService(profile);
  const folders = realHomeFolders(channel, profile);
  refuseUsedFolders(folders);
  state.profile = profile;
  state.maiaHome = join(work, "home", channel.home);
  state.environment = {
    ...process.env,
    ["HOME"]: join(work, "home"),
    ["MAIA_HOME"]: state.maiaHome,
  };
  state.dataFolder = join(
    work,
    "home/Library/Application Support",
    channel.identifier,
  );
  state.socket = join(tmpdir(), wakeSocketName(state.dataFolder, profile));
  state.created.push(...folders.web, ...folders.node, state.socket);
  report(
    "channel",
    `${channel.channel} (${channel.identifier}), profile ${profile}`,
  );
};

/** @param {Options} options */
const smoke = async (options) => {
  if (process.platform !== "darwin")
    throw new Error("The smoke check runs on macOS.");
  const work = mkdtempSync(join(tmpdir(), "maia-desktop-smoke-"));
  /** @type {Run} */
  const state = { created: [work] };
  try {
    const app = installApp(mountQuarantined(options, work, state), work, state);
    prepareHome(options, state, {
      channel: channelOfApp(app),
      work,
    });
    await openApp(options, state, work);
    await checkNode(options, state);
    await checkSingleInstance(state);
    report("result", "pass");
  } finally {
    if (await cleanUp(state)) {
      report(
        "cleanup",
        "quit the app, removed its service, detached the image and deleted the scratch folders",
      );
    } else {
      process.exitCode = 1;
    }
  }
};

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "")) {
  try {
    await smoke(parseArguments(process.argv.slice(2)));
  } catch (error) {
    console.error(
      `desktop-smoke: fail: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
