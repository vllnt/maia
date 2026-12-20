import type {
  UpdateConfirmation,
  UseConfirmation,
} from "../../../release/index.js";
import {
  INVALID_PROFILE_MESSAGE,
  isProfileName,
} from "../../profile-name/index.js";

export const TARGET_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/u;
export const DIGEST_PATTERN = /^[0-9a-f]{64}$/u;
export const CONFIRMATION_PATTERN = /^([0-9a-f]{32}):([0-9a-f]{64})$/u;

type UseOptions = {
  confirm?: string;
  confirmStdin: boolean;
  dryRun: boolean;
  profile?: string;
  yes: boolean;
};

const FLAG_OPTIONS = new Map<string, "confirmStdin" | "dryRun" | "yes">([
  ["--confirm-stdin", "confirmStdin"],
  ["--dry-run", "dryRun"],
  ["--yes", "yes"],
]);
/** `--confirm` is the earlier spelling of `--confirm-digest`; it goes after one canary (CLI-1b). */
const VALUE_OPTIONS = new Map<string, "confirm" | "profile">([
  ["--confirm", "confirm"],
  ["--confirm-digest", "confirm"],
  ["--profile", "profile"],
]);

const parseUseOptions = (
  rest: readonly string[],
  options: UseOptions,
  usage: string,
): string | UseOptions => {
  const [flag, value, ...after] = rest;
  if (flag === undefined) return options;
  const toggle = FLAG_OPTIONS.get(flag);
  if (toggle !== undefined) {
    if (options[toggle]) return `Option '${flag}' may be used only once.`;
    options[toggle] = true;
    return parseUseOptions(rest.slice(1), options, usage);
  }
  const key = VALUE_OPTIONS.get(flag);
  if (key === undefined) {
    return `Unknown release option '${flag.replaceAll(/[\p{C}]/gu, "�")}'. ${usage}`;
  }
  if (value === undefined) return `Option '${flag}' requires a value.`;
  if (options[key] !== undefined)
    return `Option '${flag}' may be used only once.`;
  options[key] = value;
  return parseUseOptions(after, options, usage);
};

/** A switch applies on one confirmation at most; none is a preview, and so is `--dry-run`. */
const exclusiveConfirmation = (
  options: UseOptions,
  digestShape: string,
): string | undefined =>
  [
    options.confirm !== undefined,
    options.confirmStdin,
    options.dryRun,
    options.yes,
  ].filter(Boolean).length > 1
    ? `Use one of '--dry-run', '--confirm-stdin', '--confirm-digest ${digestShape}', '--yes'.`
    : undefined;

export const confirmationOf = (
  options: UseOptions,
): string | UseConfirmation => {
  const conflict = exclusiveConfirmation(options, "<digest>");
  if (conflict !== undefined) return conflict;
  if (options.confirm !== undefined) {
    return DIGEST_PATTERN.test(options.confirm)
      ? { digest: options.confirm, kind: "digest" }
      : "Option '--confirm-digest' takes the 64-character digest a preview printed.";
  }
  return options.yes ? { kind: "yes" } : { kind: "none" };
};

export const updateConfirmationOf = (
  options: UseOptions,
): string | UpdateConfirmation => {
  const conflict = exclusiveConfirmation(options, "<id:digest>");
  if (conflict !== undefined) return conflict;
  if (options.confirm !== undefined) {
    const [, id, digest] = CONFIRMATION_PATTERN.exec(options.confirm) ?? [];
    return id === undefined || digest === undefined
      ? "Option '--confirm-digest' takes the <id>:<digest> a preview printed."
      : { digest, id, kind: "id" };
  }
  return options.yes ? { kind: "yes" } : { kind: "none" };
};

type Verb<TConfirmation> = {
  readonly confirmationFrom: (options: UseOptions) => string | TConfirmation;
  readonly usage: string;
};

/** What `use` and `update` share: a target, the options and the profile it checks. */
export const parseSwitch = <TConfirmation extends object>(
  target: string | undefined,
  rest: readonly string[],
  { confirmationFrom, usage }: Verb<TConfirmation>,
) => {
  if (target === undefined || !TARGET_PATTERN.test(target)) return usage;
  const options = parseUseOptions(
    rest,
    { confirmStdin: false, dryRun: false, yes: false },
    usage,
  );
  if (typeof options === "string") return options;
  const confirmation = confirmationFrom(options);
  if (typeof confirmation === "string") return confirmation;
  if (options.profile === undefined) {
    return `Option '--profile <name>' is required: a switch names the stopped profile it checks. ${usage}`;
  }
  return isProfileName(options.profile)
    ? {
        confirmation,
        ...(options.confirmStdin ? { piped: true as const } : {}),
        profile: options.profile,
        target,
      }
    : INVALID_PROFILE_MESSAGE;
};
