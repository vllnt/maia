import { Effect, type FileSystem, Option } from "effect";

import type { ExecutableVersionReader } from "./executable-version.js";

/**
 * Mitigates a race in Claude Code's Linux sandbox; it does not cure it.
 * Claude expands its built-in read denial of every process's `environ` file
 * into one `--ro-bind /dev/null` per host process and bwrap fails the whole
 * command when a process has exited before bwrap runs. Re-allowing the
 * per-process files makes Claude skip that expansion, which cuts the
 * arguments to a handful and shrinks the window: a run with Claude 2.1.302
 * went from 531 such arguments to one, the launching process's own thread.
 *
 * The allow is safe while Claude gives the sandbox a fresh procfs (the
 * `--unshare-pid` and `--proc` arguments). `enableWeakerNestedSandbox` swaps
 * it for a bind of the host's `/proc`, where this allow would expose the
 * environment of every process of the same user. Maia pins that setting to
 * false beside the allow, but a managed policy outranks inline settings. So
 * the launch withholds the allow whenever a policy source could exist. `[0-9]*` leaves
 * `self` and `thread-self` alone, which `*` would also re-allow.
 */
export const PROC_ENVIRON_ALLOW = "/proc/[0-9]*/environ";

/**
 * Claude Code versions that get the allow: 2.1.302, the version of the
 * measurement, up to but not including 2.2.0. Widen the range after a real canary run on the
 * new version, and not before.
 */
const APPROVED_FROM = [2, 1, 302] as const;
const APPROVED_BEFORE = [2, 2, 0] as const;

const compared = (version: readonly number[], bound: readonly number[]) =>
  version.reduce(
    (result, part, index) =>
      result === 0 ? Math.sign(part - (bound[index] ?? 0)) : result,
    0,
  );

/** Whether a `major.minor.patch` version lies in the approved range. */
export const inApprovedRange = (version: string): boolean => {
  const parts = version.split(".").map(Number);
  return (
    compared(parts, APPROVED_FROM) >= 0 && compared(parts, APPROVED_BEFORE) < 0
  );
};

/** Where an administrator's Claude policy lives on Linux; any entry there withholds the allow. */
const MANAGED_SETTINGS = "/etc/claude-code/managed-settings.json";
const MANAGED_SETTINGS_FOLDER = "/etc/claude-code/managed-settings.d";

/** The host Claude calls its own first-party API; a base URL there makes the account eligible for remote policy. */
const FIRST_PARTY_HOST = "api.anthropic.com";

/**
 * Claude fetches remote managed settings for subscription and API-key
 * accounts, which override inline settings, and skips them when
 * `ANTHROPIC_BASE_URL` names another host (Claude 2.1.302 marks that
 * `custom_base_url`). A gateway Connection with its own base URL gets the
 * allow, and no other kind does.
 */
const ownsBaseUrl = (baseUrl: string | undefined): boolean =>
  baseUrl !== undefined &&
  URL.canParse(baseUrl) &&
  new URL(baseUrl).host !== FIRST_PARTY_HOST;

/**
 * WSL can inherit Windows managed files. Claude 2.1.302 calls a kernel WSL
 * when its lowercased `/proc/version` contains `microsoft` or `wsl` (a custom
 * `6.12.10-WSL2-custom` counts), so the same two markers withhold here, in the
 * kernel release too. An unreadable answer withholds as well.
 */
const onWsl = (files: FileSystem.FileSystem) =>
  Effect.forEach(["/proc/version", "/proc/sys/kernel/osrelease"], (path) =>
    files.readFileString(path).pipe(
      Effect.map((text) => /microsoft|wsl/iu.test(text)),
      Effect.orElseSucceed(() => true),
    ),
  ).pipe(Effect.map((answers) => answers.includes(true)));

/** Whether any administrator Claude policy file or drop-in exists; a check of existence that parses nothing. */
const hasManagedSettings = (files: FileSystem.FileSystem) =>
  Effect.all([
    files.exists(MANAGED_SETTINGS).pipe(Effect.orElseSucceed(() => true)),
    files.readDirectory(MANAGED_SETTINGS_FOLDER).pipe(
      Effect.map((names) => names.length > 0),
      Effect.catchReason("PlatformError", "NotFound", () =>
        Effect.succeed(false),
      ),
      Effect.orElseSucceed(() => true),
    ),
  ]).pipe(Effect.map((answers) => answers.includes(true)));

type Input = {
  readonly executable: string;
  readonly executableSha256?: string;
  readonly executableVersion?: ExecutableVersionReader;
  readonly files: FileSystem.FileSystem;
  /** The gateway Connection's base URL; none for a subscription or API-key Session. */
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

/** Why the launch withholds the allow, or none when every condition holds. */
const withheldBecause = Effect.fn("ClaudeSandbox.withheldBecause")(function* (
  input: Input,
) {
  if (!ownsBaseUrl(input.gatewayBaseUrl))
    return Option.some("not a gateway Connection with its own base URL");
  if (yield* onWsl(input.files)) return Option.some("WSL or unknown kernel");
  if (yield* hasManagedSettings(input.files))
    return Option.some("administrator Claude settings present");
  const version = yield* approvedVersion(input);
  return Option.exists(version, inApprovedRange)
    ? Option.none<string>()
    : Option.some(
        `Claude version ${Option.getOrElse(version, () => "unknown")} not approved`,
      );
});

/**
 * Whether a coding launch re-allows the per-process environment files: on
 * Linux, outside WSL, for a gateway Connection with its own base URL, with no
 * administrator Claude settings, and for a Claude version in the approved
 * range read from digest-matched bytes. Anything else keeps today's settings
 * and logs one line, so a Claude update that brings the race back shows up.
 * No Session fails for this.
 */
export const procEnvironMitigation = Effect.fn(
  "ClaudeSandbox.procEnvironMitigation",
)(function* (input: Input) {
  if (input.platform !== "linux") return false;
  const reason = yield* withheldBecause(input);
  if (Option.isNone(reason)) return true;
  yield* Effect.logWarning(
    "maia.claude.sandbox_mitigation_skipped",
    new Map<string, unknown>([["reason", reason.value]]),
  );
  return false;
});
