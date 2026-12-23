import type { ConnectionDetectResult, ConnectionListResult } from "@maiaos/sdk";

import type {
  DetectedCli,
  SettingsData,
} from "../../../preview-shell/settings";
import { signInOf } from "../../cli-sign-in";
import { executorRowsOf } from "../../onboarding";
import { glyphOf } from "../../rows";

type DetectedExecutor = ConnectionDetectResult["executors"][number];

/** What a CLI's row offers: install a missing one, update one whose upkeep proposes a newer release. */
export const cliChangeOf = (
  found?: DetectedExecutor,
): DetectedCli["change"] => {
  if (found === undefined) return undefined;
  if (!found.binary.found) return "install";
  return found.upkeep?.proposal?.kind === "update-available"
    ? "update"
    : undefined;
};

/**
 * The installed CLI and the person's own login as `connection.detect`
 * found them; Maia reads them and never changes them.
 */
export const existingOf = (
  found?: DetectedExecutor,
): DetectedCli["existing"] => {
  if (!found?.binary.found) return undefined;
  const login = {
    ["custom-endpoint"]: "custom-endpoint",
    none: "signed-out",
    unknown: "unknown",
    ["vendor-login"]: "signed-in",
  } as const;
  return {
    ...(found.connection === undefined
      ? {}
      : { account: found.connection.name }),
    ...(found.endpoint === undefined ? {} : { host: found.endpoint.host }),
    ...(found.accountKind === undefined ? {} : { kind: found.accountKind }),
    login: login[found.auth],
    path: found.binary.path,
  };
};

/** Each CLI the Node detected, with its status read against the account its Sessions run on. */
export const clisOf = (
  detected: ConnectionDetectResult,
  connections: ConnectionListResult["items"],
  now: number,
): NonNullable<SettingsData["clis"]> =>
  executorRowsOf(detected, connections, now).map(
    ({ executorId, installed, label, readiness, version }) => {
      const found = detected.executors.find(
        ({ executor }) => executor === executorId,
      );
      const change = cliChangeOf(found);
      const existing = existingOf(found);
      const signIn = signInOf(
        executorId,
        installed,
        new Set(connections.map(({ name }) => name)),
      );
      return {
        ...(change === undefined ? {} : { change }),
        executorId,
        ...(existing === undefined ? {} : { existing }),
        kind: glyphOf(executorId),
        name: label,
        readiness,
        ...(signIn === undefined ? {} : { signIn }),
        ...(version === undefined ? {} : { version }),
      };
    },
  );
