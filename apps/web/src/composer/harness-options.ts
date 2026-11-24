import type { InstalledHarnessListResult, Session } from "@maiaos/sdk";
import { Effect } from "effect";

import { readNode } from "../connection";

/** One harness the Node found on its host, to show by name. */
export type HarnessOption = {
  readonly id: string;
  readonly label: string;
};

/** The harnesses the Node found on its host: `harness.installed.list`. */
export const listHarnesses = readNode((client, options) =>
  client.listInstalledHarnesses({}, options),
).pipe(Effect.map(({ items }) => harnessOptions(items)));

/** The detected harnesses, in the Node's order. A harness the Node did not detect has no option. */
export const harnessOptions = (
  items: InstalledHarnessListResult["items"],
): readonly HarnessOption[] =>
  items.flatMap(({ detected, displayName, harnessId }) =>
    detected ? [{ id: harnessId, label: displayName }] : [],
  );

/** What the selector shows for a Session: the harness it runs on, and the model and effort its record carries. */
export type Choice = {
  readonly effort?: string;
  readonly harness?: HarnessOption;
  readonly model?: string;
};

/**
 * The selector's reading of a Session. The harness is the Session's executor
 * kind: the options name it when the Node detected it, and its kind names it
 * otherwise. The model and effort show when the record carries them. A
 * Session without an executor shows nothing.
 */
export const choiceFor = (
  session: Session,
  options: readonly HarnessOption[],
): Choice => {
  const { executor } = session;
  if (executor === undefined) return {};
  return {
    ...(executor.effort === undefined ? {} : { effort: executor.effort }),
    harness: options.find(({ id }) => id === executor.kind) ?? {
      id: executor.kind,
      label: executor.kind,
    },
    ...(executor.model === undefined ? {} : { model: executor.model }),
  };
};
