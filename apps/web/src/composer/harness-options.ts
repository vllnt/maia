import type { Session } from "@maiaos/sdk";

/** One harness the selector offers, to show by name. */
export type HarnessOption = {
  readonly id: string;
  readonly label: string;
};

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
