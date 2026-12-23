import { DataList } from "@vllnt/ui";

import type { AvailableDisplay } from "../../updater";

import { FactItems, PlaceUnavailable, Section } from "./section";

/** What the Available part says while the page cannot install a release itself. */
export const APPLY_NOTE =
  "Installing a release from this page arrives in a later version.";

/**
 * What `node.update.check` says the updater last found: the release, or
 * "Up to date" when the Node runs that version, and when the updater
 * checked. With a release to install, a quiet line says the page cannot
 * install it yet; it shows no button.
 */
export const Available = ({
  display,
}: {
  readonly display: AvailableDisplay;
}) => (
  <Section title="Available">
    {display.kind === "unavailable" ? (
      <PlaceUnavailable {...display} />
    ) : (
      <>
        <DataList data-release={display.release} density="compact">
          <FactItems facts={display.facts} />
        </DataList>
        {display.release === "available" ? (
          <p className="text-muted-foreground">{APPLY_NOTE}</p>
        ) : null}
      </>
    )}
  </Section>
);
