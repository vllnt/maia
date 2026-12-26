import type { Session } from "@maiaos/protocol";

export const turnSettingsOf = ({
  executor,
  useDefaultEffort,
}: {
  readonly executor?: Session["executor"];
  readonly useDefaultEffort?: true;
}) =>
  executor === undefined
    ? undefined
    : {
        ...(executor.effort === undefined ? {} : { effort: executor.effort }),
        ...(executor.model === undefined ? {} : { model: executor.model }),
        ...(useDefaultEffort === true ? { useDefaultEffort } : {}),
      };
