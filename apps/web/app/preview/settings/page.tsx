import { DEFAULT_SECTION } from "../../../src/preview-shell/settings";
import { LiveSectionView } from "../../../src/preview-shell/settings/sections";

/**
 * The Settings address. On a phone the layout shows the list of sections and
 * hides this; wider, this shows the default section beside the sidebar's list.
 */
const SettingsPage = () => <LiveSectionView id={DEFAULT_SECTION} />;

export default SettingsPage;
