import type { ReactNode } from "react";

const MINUTE_END = 16;

/** The title and one-line summary at the top of a screen. */
export const Heading = ({
  summary,
  title,
}: {
  readonly summary: string;
  readonly title: string;
}) => (
  <header className="screen-heading">
    <h1>{title}</h1>
    <p className="lede">{summary}</p>
  </header>
);

/** A label and value pair of one record. */
export type MetaItem = readonly [label: string, value: ReactNode];

/** The facts of one record as a definition list. */
export const Meta = ({ items }: { readonly items: readonly MetaItem[] }) => (
  <dl className="meta">
    {items.map(([label, value]) => (
      <div key={label}>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
);

/** A protocol timestamp to the minute, in UTC; any other form shows as the Node sent it. */
export const Moment = ({ iso }: { readonly iso: string }) => (
  <time dateTime={iso}>
    {iso.endsWith("Z")
      ? `${iso.slice(0, MINUTE_END).replace("T", " ")} UTC`
      : iso}
  </time>
);
