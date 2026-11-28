import { LinkButton, SETTINGS_HREF } from "../../../src/preview-shell/settings";
import { EmptyState } from "../../../src/preview-shell/settings/states";

/** An address under Settings that is not a section. */
const SettingsNotFound = () => (
  <EmptyState
    action={<LinkButton href={SETTINGS_HREF}>All settings</LinkButton>}
    title="There is no such section"
  >
    Pick a section from the list, or go back to all settings.
  </EmptyState>
);

export default SettingsNotFound;
