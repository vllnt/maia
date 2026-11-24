import { Section } from "./section";

/** What the Available part says until the Node can check for a release. */
export const AVAILABLE_NOTE = "Update check arrives in a later version.";

/**
 * The room for `node.update.check`. It shows no button and no version: the
 * page names a release when the Node names one, and not before.
 */
export const Available = () => (
  <Section title="Available">
    <p className="text-muted-foreground">{AVAILABLE_NOTE}</p>
  </Section>
);
