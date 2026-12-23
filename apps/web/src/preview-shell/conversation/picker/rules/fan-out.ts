import { sessionBranchNameSchema } from "@maiaos/protocol";

import type { SessionCreateFields } from "../../../frame";

import { choose, sessionCreateFieldsOf } from "./choice";
import type { PickerChoice, PickerOffer } from "./offer";

export type { SessionStart } from "../../../frame";

/** A fan-out Session's branch: the typed one with the executor's id after it, while that still names a branch. */
const branchFor = (
  branch: string | undefined,
  executor: string,
): Pick<PickerChoice, "branch"> => {
  if (branch === undefined) return {};
  const named = `${branch}-${executor}`;
  return sessionBranchNameSchema.safeParse(named).success
    ? { branch: named }
    : {};
};

/** The fan-out executors a Session can still start on now. */
const startable = (choice: PickerChoice, options: PickerOffer) =>
  (choice.fanOut ?? []).filter((id) =>
    options.executors.some(
      (executor) => executor.id === id && executor.unavailable === undefined,
    ),
  );

/**
 * The `session.create` fields of every Session a new Session's first
 * message starts: the chosen executor first, then each fan-out executor in
 * a worktree of its own, with the model and effort that executor offers.
 * An executor whose account lists no models sends none (G05), and a typed
 * branch takes the executor's id so no two Sessions share it.
 */
export const startsOf = (
  choice: PickerChoice,
  options: PickerOffer,
): readonly SessionCreateFields[] => {
  const { branch, fanOut: _fanOut, ...single } = choice;
  const first = branch === undefined ? single : { ...single, branch };
  return [
    sessionCreateFieldsOf(first, options),
    ...startable(choice, options).map((executor) =>
      sessionCreateFieldsOf(
        {
          ...choose(single, options, { kind: "executor", value: executor }),
          ...branchFor(branch, executor),
          checkout: "worktree",
        },
        options,
      ),
    ),
  ];
};
