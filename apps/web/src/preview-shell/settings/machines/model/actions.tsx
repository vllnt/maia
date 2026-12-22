import { cn } from "@vllnt/ui";
import { Lock } from "lucide-react";

import {
  ActionButton,
  Item,
  META_TEXT,
  MUTED,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
} from "../..";

import type { Unavailable, UnavailableAction } from "./commands";

/** Why a browser can't do it yet, and the command that does it on the Node's machine. */
export const UnavailableNote = ({
  unavailable,
}: {
  readonly unavailable: Unavailable;
}) => (
  <div className={cn("mt-2 flex gap-x-1.5", META_TEXT, MUTED)}>
    <Lock aria-hidden="true" className="mt-px size-3.5 shrink-0" />
    <div className="min-w-0 space-y-0.5">
      <p className={SECONDARY}>{unavailable.reason}</p>
      {unavailable.command === undefined ? null : (
        <p>
          On the Node&apos;s machine:{" "}
          <code className={cn("block break-words font-mono", SECONDARY)}>
            {unavailable.command}
          </code>
        </p>
      )}
    </div>
  </div>
);

/** A machine action as a row: what it does, its button disabled, and why. */
export const UnavailableItem = ({
  action,
}: {
  readonly action: UnavailableAction;
}) => (
  <Item>
    <div className="flex flex-col gap-y-2 sm:flex-row sm:items-center sm:justify-between sm:gap-x-4">
      <p className={cn("min-w-0", ROW_TEXT, PRIMARY)}>{action.detail}</p>
      <ActionButton disabled>{action.label}</ActionButton>
    </div>
    <UnavailableNote unavailable={action.unavailable} />
  </Item>
);

/** A block's empty state: nothing to list yet, and why. */
export const MissingItem = ({
  text,
  unavailable,
}: {
  readonly text: string;
  readonly unavailable: Unavailable;
}) => (
  <Item>
    <p className={cn(ROW_TEXT, MUTED)}>{text}</p>
    <UnavailableNote unavailable={unavailable} />
  </Item>
);
