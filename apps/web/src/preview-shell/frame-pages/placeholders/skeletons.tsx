import type { ReactNode } from "react";

import { AsciiSpinner } from "../../ascii";
import type { Route } from "../../frame";

/*
 * The shapes the window takes before the Node's first answer: the centre as
 * the page it will be (a chat, a table or a list), the rail's rows and the
 * Sessions panel. `loading.tsx` shows the centre's while a route streams; the
 * frame shows all three until the first snapshot. Hairline blocks at their
 * final height: no fill, no pulse, no text the data would replace.
 */

/** What a page looks like: a conversation, a table of records or a list of links. */
export type SkeletonShape = "chat" | "list" | "table";

/** A static hairline block at a line's final height. */
const Block = ({ className }: { readonly className: string }) => (
  <div
    className={`rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] ${className}`}
  />
);

const CHAT = (
  <>
    <div className="flex flex-1 flex-col gap-y-4 px-[var(--shell-chat-pad-x)] py-6">
      <Block className="h-9 w-2/5 self-end" />
      <Block className="h-3.5 w-4/5" />
      <Block className="h-3.5 w-3/5" />
      <Block className="h-3.5 w-2/3" />
    </div>
    <div className="px-[var(--shell-chat-pad-x)] pb-4">
      <Block className="h-24 w-full" />
    </div>
  </>
);

const TABLE_ROWS = ["w-1/3", "w-2/5", "w-1/4", "w-1/3", "w-2/5"];

const TABLE = (
  <div className="flex flex-col px-[var(--shell-chat-pad-x)] py-6">
    <Block className="mb-4 h-5 w-1/4" />
    {TABLE_ROWS.map((width, index) => (
      <div
        className="flex items-center gap-x-4 border-b border-[oklch(var(--shell-divider))] py-3"
        key={index}
      >
        <Block className={`h-3.5 ${width}`} />
        <Block className="h-3.5 w-1/6" />
        <Block className="ml-auto h-3.5 w-16" />
      </div>
    ))}
  </div>
);

const LIST = (
  <div className="flex flex-col gap-y-3 px-[var(--shell-chat-pad-x)] py-6">
    <Block className="h-5 w-1/4" />
    <Block className="mb-2 h-3.5 w-2/5" />
    {[0, 1, 2, 3].map((index) => (
      <Block className="h-10 w-full" key={index} />
    ))}
  </div>
);

const BODY: Readonly<Record<SkeletonShape, ReactNode>> = {
  chat: CHAT,
  list: LIST,
  table: TABLE,
};

/**
 * The page's header and body as hairline blocks at their final height, with
 * the ASCII loading motion in the header.
 */
export const CentreSkeleton = ({
  label,
  shape = "chat",
}: {
  readonly label: string;
  readonly shape?: SkeletonShape;
}) => (
  <div
    aria-busy="true"
    className="flex h-full flex-col bg-[oklch(var(--shell-canvas))]"
    data-shape={shape}
    data-testid="centre-skeleton"
  >
    <div className="flex h-[var(--shell-header-h)] shrink-0 items-center gap-x-2.5 border-b border-[oklch(var(--shell-divider))] px-[var(--shell-header-pad-x)]">
      <Block className="size-[22px]" />
      <AsciiSpinner label={label} motion="load" />
    </div>
    {BODY[shape]}
  </div>
);

/** The pages that are not a chat, by the route kind that names them. */
const SHAPES: Partial<Record<Route["kind"], SkeletonShape>> = {
  agents: "table",
  goal: "list",
  goals: "table",
  inbox: "table",
  new: "list",
  "new-loose": "list",
  "project-routine": "list",
  routine: "list",
  routines: "table",
  settings: "list",
};

/** The shape of the page a route names; a chat for every other page. */
export const skeletonShapeOf = (route: Route | undefined): SkeletonShape =>
  (route === undefined ? undefined : SHAPES[route.kind]) ?? "chat";

/** The rail's rows: the search field, the destinations, then the Projects. */
export const RailSkeleton = () => (
  <div
    aria-hidden="true"
    className="flex h-full flex-col gap-y-2 bg-[oklch(var(--shell-rail-bg))] px-[var(--shell-rail-row-pad-l)] py-3"
    data-testid="rail-skeleton"
  >
    <Block className="mb-2 h-8 w-full" />
    {[0, 1, 2, 3].map((index) => (
      <Block className="h-6 w-3/5" key={`nav-${index}`} />
    ))}
    <Block className="mt-4 h-3 w-1/4" />
    {[0, 1, 2].map((index) => (
      <Block className="h-6 w-4/5" key={`project-${index}`} />
    ))}
  </div>
);

/** The Sessions panel: its header and Session rows of two lines each. */
export const PanelSkeleton = () => (
  <div
    aria-hidden="true"
    className="flex h-full flex-col gap-y-3 px-4 py-3"
    data-testid="panel-skeleton"
  >
    <Block className="mb-2 h-6 w-1/3" />
    {[0, 1, 2, 3].map((index) => (
      <div className="flex flex-col gap-y-1.5" key={index}>
        <Block className="h-3.5 w-4/5" />
        <Block className="h-3 w-2/5" />
      </div>
    ))}
  </div>
);
