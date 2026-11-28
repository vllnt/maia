"use client";

import { SETTINGS_HREF } from "../../../src/preview-shell/settings";
import { ErrorState } from "../../../src/preview-shell/settings/states";

/** A section that failed to render: the list stays usable, and the person can retry. */
const SettingsError = ({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) => (
  <ErrorState
    home={{ href: SETTINGS_HREF, label: "All settings" }}
    {...(error.digest === undefined ? {} : { requestId: error.digest })}
    retry={reset}
    title="Couldn't load this section"
  >
    Something went wrong while showing it. Trying again may help.
  </ErrorState>
);

export default SettingsError;
