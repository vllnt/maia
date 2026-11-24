"use client";

import { useState } from "react";

import { cn, Tabs, TabsContent, TabsList, TabsTrigger } from "@vllnt/ui";

import { Scrim } from "../overlay";
import type { SessionEntry } from "../session-state";

import { Details } from "./details";
import { ThreadsList } from "./list";

type Tab = "details" | "threads";

/** The two tabs of the pane. */
const PaneTabs = ({
  focused,
  isMajor,
  now,
  onChanged,
  onPick,
  projectId,
  threads,
}: Omit<Props, "onClose" | "open">) => {
  const [chosen, setChosen] = useState<Tab | undefined>();
  return (
    <Tabs
      className="flex min-h-0 flex-1 flex-col"
      onValueChange={(value) => {
        if (value === "details" || value === "threads") setChosen(value);
      }}
      value={chosen ?? (isMajor ? "threads" : "details")}
    >
      <TabsList className="h-10 shrink-0 justify-start rounded-none border-b border-border bg-transparent p-0 px-2">
        <TabsTrigger value="threads">Threads</TabsTrigger>
        <TabsTrigger value="details">Details</TabsTrigger>
      </TabsList>
      <TabsContent className="mt-0 p-2" value="threads">
        {projectId === undefined ? (
          <p className="text-muted-foreground">No Project</p>
        ) : (
          <ThreadsList
            entries={threads}
            focusedId={focused?.session.id}
            now={now}
            onPick={onPick}
            projectId={projectId}
          />
        )}
      </TabsContent>
      <TabsContent className="mt-0 p-2" value="details">
        {focused === undefined ? (
          <p className="text-muted-foreground">No Session</p>
        ) : (
          <Details
            entry={focused}
            key={focused.session.id}
            onChanged={onChanged}
          />
        )}
      </TabsContent>
    </Tabs>
  );
};

type Props = {
  /** The Session the centre shows; absent while the Project has none. */
  readonly focused?: SessionEntry;
  /** True when the centre shows the Project's major Session. */
  readonly isMajor: boolean;
  /** The clock at the last read of the Sessions, in milliseconds. */
  readonly now: number;
  readonly onChanged: () => void;
  readonly onClose: () => void;
  /** Called when a person opens a Session from Threads. */
  readonly onPick: () => void;
  readonly open: boolean;
  readonly projectId?: string;
  /** The Project's Sessions other than its major one. */
  readonly threads: readonly SessionEntry[];
};

/**
 * The right pane: Threads and Details. Threads opens first on a major
 * Session and Details on one drilled into, until a person picks a tab. Shut,
 * it takes no room; from `lg` up it sits beside the centre pane, and below
 * that it covers the right of the page, under the top bar, until the top
 * bar's toggle or a tap beside it closes it.
 */
export const RightPane = ({ onClose, open, ...tabs }: Props) => (
  <>
    {open ? <Scrim name="right-pane" onClose={onClose} /> : null}
    <aside
      aria-label="Right pane"
      className={cn(
        "fixed bottom-0 right-0 top-10 z-30 w-72 max-w-full flex-col overflow-y-auto border-l border-border bg-background font-mono text-xs lg:static lg:z-auto lg:shrink-0",
        open ? "flex" : "hidden",
      )}
      id="right-pane"
    >
      <PaneTabs {...tabs} />
    </aside>
  </>
);
