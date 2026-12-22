import { NativeSelect } from "@vllnt/ui";

import type { Choice, HarnessOption } from "./harness-options";

/** Where a person changes the harness or model of a started Session instead of this line. */
export const CHANGE_HINT =
  "To move this Session to another harness or model, use New Session with… in the conversation's picker.";

/**
 * The compact harness, model and effort line under the composer. It shows
 * the options its caller passes and the harness, model and effort the
 * Session's record carries, as text: the conversation's picker owns the
 * change (`session.switch`, which starts a successor Session), and no
 * operation changes the effort of a started Session. A part the data
 * cannot supply does not appear, and with none the line is absent.
 */
export const HarnessSelector = ({
  choice,
  options,
}: {
  readonly choice: Choice;
  readonly options: readonly HarnessOption[];
}) => {
  const { effort, harness, model } = choice;
  const listed =
    harness === undefined || options.some(({ id }) => id === harness.id)
      ? options
      : [...options, harness];
  if (listed.length === 0 && model === undefined && effort === undefined)
    return null;
  return (
    <div
      className="flex min-w-0 items-center gap-2 text-muted-foreground"
      data-testid="harness-selector"
    >
      {listed.length === 0 ? null : (
        <span title={CHANGE_HINT}>
          <NativeSelect
            aria-label="Harness"
            className="h-7 border-transparent bg-transparent py-0 pl-1 pr-8 text-xs"
            disabled
            title={CHANGE_HINT}
            value={harness?.id ?? ""}
          >
            {harness === undefined ? <option value="">Harness</option> : null}
            {listed.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </span>
      )}
      {model === undefined ? null : (
        <span className="truncate" data-field="model" title="Model">
          {model}
        </span>
      )}
      {effort === undefined ? null : (
        <span className="shrink-0" data-field="effort" title="Effort">
          {effort}
        </span>
      )}
    </div>
  );
};
