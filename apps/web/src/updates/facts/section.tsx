import { type ReactNode, useId } from "react";

import {
  cn,
  DataListItem,
  DataListLabel,
  DataListValue,
  Heading,
} from "@vllnt/ui";

import type { Fact, Unavailable } from "../../updater";

/** The look of a group's name: small, muted, upper case, as the sidebar's. */
export const GROUP_TITLE =
  "text-[11px] font-normal uppercase tracking-wider text-muted-foreground";

/** One part of a Node's page: a hairline above it and a quiet name, which labels it for a screen reader. */
export const Section = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="space-y-2 border-t border-border pt-3"
    >
      <Heading className={cn(GROUP_TITLE, "font-mono")} id={id} level={4}>
        {title}
      </Heading>
      {children}
    </section>
  );
};

/** The lines of a place, inside its `DataList`: each value as the Node gave it, an instant as a `time`. */
export const FactItems = ({ facts }: { readonly facts: readonly Fact[] }) =>
  facts.map(({ dateTime, key, label, value }) => (
    <DataListItem key={key}>
      <DataListLabel>{label}</DataListLabel>
      <DataListValue data-testid={key}>
        {dateTime === undefined ? (
          value
        ) : (
          <time dateTime={dateTime}>{value}</time>
        )}
      </DataListValue>
    </DataListItem>
  ));

/** A place whose read the Node refused: what the page cannot show, and the Node's words for why. */
export const PlaceUnavailable = ({ text, title }: Unavailable) => (
  <div className="space-y-1" data-testid="place-unavailable">
    <p className="font-medium">{title}</p>
    <p className="whitespace-pre-wrap break-words text-muted-foreground">
      {text}
    </p>
  </div>
);
