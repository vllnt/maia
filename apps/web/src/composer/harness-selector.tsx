import { NativeSelect } from "@vllnt/ui";

import type { Choice, HarnessOption } from "./harness-options";

/** Why this page cannot change the harness of a Session. */
export const CHANGE_HINT =
  "Changing the harness of a Session arrives in a later version.";

/**
 * The compact harness, model and effort line under the composer. It shows
 * what the Node supplied: the harnesses `harness.installed.list` found, and
 * the harness, model and effort the Session's record carries. The Node has no
 * model list and no operation that changes the harness of a Session, so the
 * harness field cannot change and model and effort are text. A part the data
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
