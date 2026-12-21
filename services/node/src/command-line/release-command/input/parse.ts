import { isAbsolute } from "node:path";

import type {
  UpdateConfirmation,
  UseConfirmation,
} from "../../../release/index.js";

import {
  confirmationOf,
  parseSwitch,
  TARGET_PATTERN,
  updateConfirmationOf,
} from "./switch.js";

export const RELEASE_USAGE = [
  "maia-node release status [--json]",
  "maia-node release install <version|nightly|canary> [--from <archive>] [--json]",
  "maia-node release use <version|nightly|canary|previous> --profile <name> [--dry-run | --confirm-stdin | --confirm-digest <digest> | --yes] [--json]",
  "maia-node release update <version|nightly|canary> --profile <name> [--dry-run | --confirm-stdin | --confirm-digest <id:digest> | --yes] [--json]",
] as const;

export type ReleaseCommandLine =
  | {
      /** An absolute path to an archive of an installed tree; the install then downloads nothing. */
      readonly archive?: string;
      readonly command: "release-install";
      readonly json: boolean;
      readonly request: string;
    }
  | { readonly command: "release-status"; readonly json: boolean }
  | {
      readonly command: "release-update";
      readonly confirmation: UpdateConfirmation;
      readonly json: boolean;
      /** `--confirm-stdin`: `readPipedConfirmation` takes the confirmation from standard input. */
      readonly piped?: true;
      readonly profile: string;
      readonly request: string;
    }
  | {
      readonly command: "release-use";
      readonly confirmation: UseConfirmation;
      readonly json: boolean;
      /** `--confirm-stdin`: `readPipedConfirmation` takes the confirmation from standard input. */
      readonly piped?: true;
      readonly profile: string;
      readonly target: string;
    };

const useUsage = `Use '${RELEASE_USAGE[2]}'.`;
const updateUsage = `Use '${RELEASE_USAGE[3]}'.`;

const parseUse = (
  target: string | undefined,
  rest: readonly string[],
  json: boolean,
): ReleaseCommandLine | string => {
  const parsed = parseSwitch(target, rest, {
    confirmationFrom: confirmationOf,
    usage: useUsage,
  });
  return typeof parsed === "string"
    ? parsed
    : { command: "release-use", json, ...parsed };
};

const parseUpdate = (
  target: string | undefined,
  rest: readonly string[],
  json: boolean,
): ReleaseCommandLine | string => {
  const parsed = parseSwitch(target, rest, {
    confirmationFrom: updateConfirmationOf,
    usage: updateUsage,
  });
  return typeof parsed === "string"
    ? parsed
    : {
        command: "release-update",
        confirmation: parsed.confirmation,
        json,
        ...(parsed.piped === undefined ? {} : { piped: true as const }),
        profile: parsed.profile,
        request: parsed.target,
      };
};

/**
 * `release install <request>`, or `release install <version> --from <archive>`:
 * an archive holds one exact version, so the parser refuses a channel name with it.
 */
const parseInstall = (
  target: string,
  rest: readonly string[],
  json: boolean,
): ReleaseCommandLine | string => {
  const usage = `Use '${RELEASE_USAGE[1]}'.`;
  if (!TARGET_PATTERN.test(target)) return usage;
  if (rest.length === 0)
    return { command: "release-install", json, request: target };
  const [flag, archive, ...after] = rest;
  if (flag !== "--from" || archive === undefined || after.length > 0) {
    return usage;
  }
  if (!isAbsolute(archive) || /[\0\r\n]/u.test(archive)) {
    return "Option '--from' takes the absolute path of a release archive.";
  }
  if (target === "nightly" || target === "canary") {
    return "Option '--from' takes an exact version, not a channel name.";
  }
  return { archive, command: "release-install", json, request: target };
};

/** Reads `release status|install|use` and its options, or says what is wrong. */
export const parseReleaseCommandLine = (
  arguments_: readonly string[],
): ReleaseCommandLine | string => {
  const jsonCount = arguments_.filter((value) => value === "--json").length;
  if (jsonCount > 1) return "Option '--json' may be used only once.";
  const json = jsonCount === 1;
  const [, subcommand, target, ...rest] = arguments_.filter(
    (value) => value !== "--json",
  );
  if (subcommand === "status" && target === undefined) {
    return { command: "release-status", json };
  }
  if (subcommand === "install" && target !== undefined) {
    return parseInstall(target, rest, json);
  }
  if (subcommand === "use") return parseUse(target, rest, json);
  if (subcommand === "update") return parseUpdate(target, rest, json);
  return `Use one of: ${RELEASE_USAGE.map((line) => `'${line}'`).join(", ")}.`;
};
