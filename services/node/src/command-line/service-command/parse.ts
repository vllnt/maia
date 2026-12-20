import type { ServiceConfirmation } from "../../service/index.js";
import {
  INVALID_PROFILE_MESSAGE,
  isProfileName,
} from "../profile-name/index.js";

const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
const TWO_PHASE = "[--dry-run | --confirm-digest <digest> | --yes]";

export const SERVICE_USAGE = [
  "maia-node service show [--profile <name>] [--json]",
  "maia-node service start [--profile <name>] [--json]",
  `maia-node service install [--profile <name>] [--updater] ${TWO_PHASE} [--json]`,
  `maia-node service remove [--profile <name>] ${TWO_PHASE} [--json]`,
] as const;

const USAGE = `Use one of: ${SERVICE_USAGE.map((line) => `'${line}'`).join(", ")}.`;

export type ServiceCommandLine = {
  readonly command: "install" | "remove" | "show" | "start";
  readonly confirmation: ServiceConfirmation;
  readonly json: boolean;
  readonly profile: string;
  /** `install --updater`: also write the profile's updater agent. */
  readonly updater?: true;
};

type Options = {
  readonly flags: readonly string[];
  readonly values: Readonly<Record<string, string>>;
};

const FLAGS = new Set(["--dry-run", "--json", "--updater", "--yes"]);
const VALUES = new Set(["--confirm-digest", "--profile"]);

const parseOptions = (
  tokens: readonly string[],
  found: Options,
): Options | string => {
  const [option, value, ...after] = tokens;
  if (option === undefined) return found;
  if (found.flags.includes(option) || option in found.values) {
    return `Option '${option}' may be used only once.`;
  }
  if (FLAGS.has(option)) {
    return parseOptions(tokens.slice(1), {
      ...found,
      flags: [...found.flags, option],
    });
  }
  if (!VALUES.has(option)) {
    return `Unknown service option '${option.replaceAll(/[\p{C}]/gu, "�")}'. ${USAGE}`;
  }
  return value === undefined
    ? `Option '${option}' requires a value.`
    : parseOptions(after, {
        ...found,
        values: { ...found.values, [option]: value },
      });
};

/** A change applies on one confirmation at most; none is a preview, and so is `--dry-run`. */
const confirmationOf = (
  { flags, values }: Options,
  command: ServiceCommandLine["command"],
): ServiceConfirmation | string => {
  const digest = values["--confirm-digest"];
  const given = [
    flags.includes("--dry-run"),
    flags.includes("--yes"),
    digest !== undefined,
  ].filter(Boolean).length;
  if (given > (command === "show" || command === "start" ? 0 : 1)) return USAGE;
  if (digest === undefined) {
    return { kind: flags.includes("--yes") ? "yes" : "none" };
  }
  return DIGEST_PATTERN.test(digest)
    ? { digest, kind: "digest" }
    : "Option '--confirm-digest' takes the 64-character digest a preview printed.";
};

const COMMANDS: ReadonlySet<string> = new Set([
  "install",
  "remove",
  "show",
  "start",
]);

const isCommand = (
  word: string | undefined,
): word is ServiceCommandLine["command"] =>
  word !== undefined && COMMANDS.has(word);

/** Reads `service show|start|install|remove` and its options, or says what is wrong. */
export const parseServiceCommandLine = (
  arguments_: readonly string[],
): ServiceCommandLine | string => {
  const [, command, ...rest] = arguments_;
  if (!isCommand(command)) return USAGE;
  const options = parseOptions(rest, { flags: [], values: {} });
  if (typeof options === "string") return options;
  const confirmation = confirmationOf(options, command);
  if (typeof confirmation === "string") return confirmation;
  const profile = options.values["--profile"] ?? "default";
  const updater = options.flags.includes("--updater");
  if (updater && command !== "install") {
    return "Option '--updater' belongs to 'service install' alone.";
  }
  return isProfileName(profile)
    ? {
        command,
        confirmation,
        json: options.flags.includes("--json"),
        profile,
        ...(updater ? { updater } : {}),
      }
    : INVALID_PROFILE_MESSAGE;
};
