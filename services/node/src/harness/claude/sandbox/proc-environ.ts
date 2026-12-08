import { Effect, type FileSystem, Option, Schema } from "effect";

import type { ExecutableVersionReader } from "./executable-version.js";

/**
 * Mitigates a race in Claude Code's Linux sandbox; it does not cure it.
 * Claude expands its built-in read denial of every process's `environ` file
 * into one `--ro-bind /dev/null` per host process and bwrap fails the whole
 * command when a process has exited before bwrap runs. Re-allowing the
 * per-process files makes Claude skip that expansion, which cuts the
 * arguments to a handful and shrinks the window: a run with Claude 2.1.302
 * went from 531 such arguments to one, the launching process's own thread.
 * Claude 2.1.325 failed every command on that one: bwrap could not make
 * `/proc/<claude pid>/task/<same id>/environ`. Claude resolves `/proc/self`
 * to its own process, so `/proc/self/task/*` re-allows that file and no
 * other process's threads: a measured run kept no per-thread bind. Those
 * binds land before bwrap's fresh `/proc` mount covers them, so they never
 * hid anything from the command.
 *
 * The allow is safe while Claude gives the sandbox a fresh procfs (the
 * `--unshare-pid` and `--proc` arguments). `enableWeakerNestedSandbox` swaps
 * it for a bind of the host's `/proc`, where this allow would expose the
 * environment of every process of the same user. Maia pins that setting to
 * false beside the allow, but a managed policy outranks inline settings. So
 * the launch withholds the allow whenever a policy source could turn that
 * setting on: a remote policy, or an administrator file that sets it or a key
 * Maia does not check. `[0-9]*` leaves
 * `self` and `thread-self` alone, which `*` would also re-allow.
 */
export const PROC_ENVIRON_ALLOWS = [
  "/proc/[0-9]*/environ",
  "/proc/self/task/*/environ",
] as const;

/**
 * Claude Code versions that get the allow: 2.1.302, the version of the
 * measurement, up to but not including 2.2.0. Widen the range after a real canary run on the
 * new version, and not before.
 */
const APPROVED_FROM = [2, 1, 302] as const;
const APPROVED_BEFORE = [2, 2, 0] as const;
const APPROVED_RANGE = "2.1.302 up to, not including, 2.2.0";

const compared = (version: readonly number[], bound: readonly number[]) =>
  bound.reduce(
    (result, part, index) =>
      result === 0 ? Math.sign((version[index] ?? 0) - part) : result,
    0,
  );

/** A whole `major.minor.patch` version and nothing else; `2.1`, `2.1.302-rc` or `2.01.302` is not one. */
const STRICT_VERSION =
  /^(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})\.(?:0|[1-9]\d{0,5})$/u;

/** Whether a strict `major.minor.patch` version lies in the approved range. */
export const inApprovedRange = (version: string): boolean => {
  if (!STRICT_VERSION.test(version)) return false;
  const parts = version.split(".").map(Number);
  return (
    compared(parts, APPROVED_FROM) >= 0 && compared(parts, APPROVED_BEFORE) < 0
  );
};

/** Where an administrator's Claude policy lives on Linux: one file and a drop-in folder. */
const MANAGED_SETTINGS = "/etc/claude-code/managed-settings.json";
const MANAGED_SETTINGS_FOLDER = "/etc/claude-code/managed-settings.d";

/**
 * Top-level settings an administrator file may set without withholding the
 * allow: hooks and permission rules change what tools may do, never which
 * procfs the sandbox mounts. A `sandbox` object counts while every key it
 * sets is one of `SAFE_SANDBOX_VALUES`, set to its safe value. Any other key
 * could name a further policy source or an environment variable Maia does not
 * track, so it withholds.
 */
const HARMLESS_MANAGED_KEYS: ReadonlySet<string> = new Set([
  "$schema",
  "hooks",
  "permissions",
  "sandbox",
]);

/**
 * The `sandbox` keys an administrator file may set, each with the one value
 * that keeps the sandbox on and its procfs fresh. Any other key, or another
 * value, withholds.
 */
const SAFE_SANDBOX_VALUES: ReadonlyMap<string, boolean> = new Map([
  ["enabled", true],
  ["enableWeakerNestedSandbox", false],
]);

/** Any JSON document; the checks below read its shape. */
const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Why one administrator file's settings withhold the allow, or none: a file
 * that is not a JSON object, a key outside the harmless set, or a sandbox
 * that turns the weaker nested mode on or names it with a non-false value.
 */
export const managedSettingsConflict = (
  path: string,
  text: string,
): Option.Option<string> => {
  const parsed = decodeJson(text);
  if (Option.isNone(parsed) || !isRecord(parsed.value))
    return Option.some(`${path} is not a JSON object Maia can check`);
  const settings = parsed.value;
  const other = Object.keys(settings).find(
    (key) => !HARMLESS_MANAGED_KEYS.has(key),
  );
  if (other !== undefined)
    return Option.some(
      `${path} sets '${other.slice(0, 64)}', which Maia does not check`,
    );
  const sandbox = settings.sandbox;
  if (sandbox === undefined) return Option.none();
  if (!isRecord(sandbox))
    return Option.some(
      `${path} sets 'sandbox' to a value that is not an object`,
    );
  const unsafe = Object.entries(sandbox).find(
    ([key, value]) => SAFE_SANDBOX_VALUES.get(key) !== value,
  );
  return unsafe === undefined
    ? Option.none()
    : Option.some(`${path} sets 'sandbox.${unsafe[0].slice(0, 64)}'`);
};

const unreadable = (path: string) => Option.some(`${path} could not be read`);

/** One administrator file: absent gives none, unreadable or conflicting gives why. */
const managedFileConflict = (files: FileSystem.FileSystem, path: string) =>
  files.readFileString(path).pipe(
    Effect.map((text) => managedSettingsConflict(path, text)),
    Effect.catchReason("PlatformError", "NotFound", () =>
      Effect.succeed(Option.none<string>()),
    ),
    Effect.orElseSucceed(() => unreadable(path)),
  );

/**
 * The first administrator setting that withholds the allow, read from the
 * policy file and every drop-in, or none. A folder Maia cannot list
 * withholds; an absent one does not.
 */
const managedSettingsReason = (files: FileSystem.FileSystem) =>
  Effect.gen(function* () {
    const main = yield* managedFileConflict(files, MANAGED_SETTINGS);
    if (Option.isSome(main)) return main;
    const names = yield* files.readDirectory(MANAGED_SETTINGS_FOLDER).pipe(
      Effect.map((entries) => Option.some([...entries].sort())),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed(Option.some<readonly string[]>([])),
      ),
      Effect.orElseSucceed(() => Option.none<readonly string[]>()),
    );
    if (Option.isNone(names)) return unreadable(MANAGED_SETTINGS_FOLDER);
    const reasons = yield* Effect.forEach(names.value, (name) =>
      managedFileConflict(files, `${MANAGED_SETTINGS_FOLDER}/${name}`),
    );
    return Option.firstSomeOf(reasons);
  });

/** The host Claude calls its own first-party API; a base URL there makes the account eligible for remote policy. */
const FIRST_PARTY_HOST = "api.anthropic.com";

/** An `http://` or `https://` start, then an authority with no user info, ended by a path, query, fragment or the end. */
const PLAIN_ORIGIN = /^https?:\/\/[^/?#@\\]+(?:[/?#]|$)/iu;

/** Whether a value holds a space or an ASCII control character, which a URL parser strips or drops before it reads the host. */
const hasSpaceOrControl = (value: string): boolean =>
  Array.from(
    { length: value.length },
    (_, index) => value.codePointAt(index) ?? 0,
  ).some((code) => code <= 32 || code === 127);

/**
 * Claude fetches remote managed settings for subscription and API-key
 * accounts, which override inline settings, and skips them when
 * `ANTHROPIC_BASE_URL` names another host (Claude 2.1.302 marks that
 * `custom_base_url`). A gateway Connection with its own base URL gets the
 * allow, and no other kind does: a CLI-config account keeps the user's own
 * Claude folder, whose cached state Maia does not read. The base URL must be
 * free of spaces and control characters, start with `http://` or
 * `https://`, carry no user info and name a host with no empty label;
 * Claude's host with one trailing dot or any port is still Claude's host.
 */
const ownsBaseUrl = (baseUrl: string | undefined): boolean => {
  if (
    baseUrl === undefined ||
    hasSpaceOrControl(baseUrl) ||
    !PLAIN_ORIGIN.test(baseUrl) ||
    !URL.canParse(baseUrl)
  )
    return false;
  const host = new URL(baseUrl).hostname.replace(/\.$/u, "");
  return (
    host.split(".").every((label) => label !== "") && host !== FIRST_PARTY_HOST
  );
};

/**
 * WSL can inherit Windows managed files. Claude 2.1.302 calls a kernel WSL
 * when its lowercased `/proc/version` contains `microsoft` or `wsl` (a custom
 * `6.12.10-WSL2-custom` counts), so the same two markers withhold here, in the
 * kernel release too. An unreadable or empty answer withholds as well.
 */
const onWsl = (files: FileSystem.FileSystem) =>
  Effect.forEach(["/proc/version", "/proc/sys/kernel/osrelease"], (path) =>
    files.readFileString(path).pipe(
      Effect.map((text) => text.trim() === "" || /microsoft|wsl/iu.test(text)),
      Effect.orElseSucceed(() => true),
    ),
  ).pipe(Effect.map((answers) => answers.includes(true)));

type Input = {
  readonly executable: string;
  readonly executableSha256?: string;
  readonly executableVersion?: ExecutableVersionReader;
  readonly files: FileSystem.FileSystem;
  /** The gateway Connection's base URL; none for a subscription, API-key or CLI-config Session. */
  readonly gatewayBaseUrl?: string;
  readonly platform: NodeJS.Platform;
};

const approvedVersion = (input: Input) =>
  input.executableVersion === undefined || input.executableSha256 === undefined
    ? Effect.succeed(Option.none<string>())
    : input.executableVersion({
        path: input.executable,
        sha256: input.executableSha256,
      });

/**
 * Why this Linux host withholds the allow whatever the Connection, or none:
 * a WSL or unreadable kernel, or an administrator setting that conflicts.
 * `node status` reports the same answer.
 */
export const hostWithheldReason = Effect.fn("ClaudeSandbox.hostWithheldReason")(
  function* (files: FileSystem.FileSystem) {
    if (yield* onWsl(files))
      return Option.some(
        "the kernel looks like WSL, or its banner cannot be read, so Windows policy files may apply",
      );
    return yield* managedSettingsReason(files);
  },
);

/** Why the launch withholds the allow, or none when every condition holds. */
const withheldBecause = Effect.fn("ClaudeSandbox.withheldBecause")(function* (
  input: Input,
) {
  if (!ownsBaseUrl(input.gatewayBaseUrl))
    return Option.some(
      "the Session's Connection is not a gateway with its own base URL, so a remote administrator policy could turn on the vendor sandbox's weaker nested mode",
    );
  const host = yield* hostWithheldReason(input.files);
  if (Option.isSome(host)) return host;
  const version = yield* approvedVersion(input);
  return Option.exists(version, inApprovedRange)
    ? Option.none<string>()
    : Option.some(
        `the approved agent CLI's version (${Option.getOrElse(version, () => "unreadable")}) is outside ${APPROVED_RANGE}`,
      );
});

/** The coding sandbox's decision: whether the allow applies, and why not when Maia withheld it on Linux. */
export type ProcEnvironDecision =
  | { readonly applies: false; readonly withheld?: string }
  | { readonly applies: true };

/**
 * Whether a coding launch re-allows the per-process environment files: on
 * Linux, outside WSL, for a gateway Connection with its own base URL, with no
 * conflicting administrator setting, and for a version in the approved range
 * read from digest-matched bytes. Anything else keeps today's settings, logs
 * one line and hands the reason back, so the Session can say why when the
 * race strikes. No Session fails for this.
 */
export const procEnvironMitigation = Effect.fn(
  "ClaudeSandbox.procEnvironMitigation",
)(function* (input: Input): Effect.fn.Return<ProcEnvironDecision> {
  if (input.platform !== "linux") return { applies: false };
  const reason = yield* withheldBecause(input);
  if (Option.isNone(reason)) return { applies: true };
  yield* Effect.logWarning(
    "maia.claude.sandbox_mitigation_skipped",
    new Map<string, unknown>([["reason", reason.value]]),
  );
  return { applies: false, withheld: reason.value };
});
