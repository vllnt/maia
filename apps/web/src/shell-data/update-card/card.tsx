"use client";

import { Button } from "@vllnt/ui";

import type { UpdateCard } from "../../host";

/** What the card says, per state. */
export const UPDATE_TEXT = {
  busy: "A Session is working. Restarting now would interrupt it.",
  failed: "The update did not install. Maia keeps this version.",
  waiting: "Maia restarts to update once no Session is working.",
} as const;

/** What the card's buttons do. */
export type UpdateCardActions = {
  readonly onLater: () => void;
  readonly onNow: () => void;
  readonly onWhenIdle: () => void;
};

/**
 * The update card the shell's window shows below its top bar while a newer Maia
 * is ready: its version, Restart to update and Later. When a working
 * Session makes the page busy, it says so and offers Update when idle.
 * Later hides the card; a shell that waits for idle keeps waiting. It
 * renders nothing while no update is ready.
 */
export const ShellUpdateCard = ({
  actions: { onLater, onNow, onWhenIdle },
  card,
}: {
  readonly actions: UpdateCardActions;
  readonly card: UpdateCard;
}) => {
  if (card.kind === "none") return null;
  return (
    <section
      aria-label="Update"
      className="fixed top-14 right-4 z-50 w-[min(20rem,calc(100vw-2rem))] space-y-2 rounded-lg border bg-background p-3 text-sm shadow-lg"
      data-testid="shell-update-card"
      role="status"
    >
      <p className="font-semibold">Maia {card.version} is ready</p>
      {card.kind === "offer" && card.busy ? (
        <p className="text-muted-foreground">{UPDATE_TEXT.busy}</p>
      ) : null}
      {card.kind === "waiting" ? (
        <p className="text-muted-foreground">{UPDATE_TEXT.waiting}</p>
      ) : null}
      {card.kind === "failed" ? (
        <p className="text-muted-foreground">{UPDATE_TEXT.failed}</p>
      ) : null}
      <div className="flex justify-end gap-2">
        {card.kind === "updating" ? null : (
          <Button onClick={onLater} size="sm" variant="ghost">
            Later
          </Button>
        )}
        {card.kind === "offer" && card.busy ? (
          <Button onClick={onWhenIdle} size="sm">
            Update when idle
          </Button>
        ) : null}
        {card.kind === "offer" && !card.busy ? (
          <Button onClick={onNow} size="sm">
            Restart to update
          </Button>
        ) : null}
        {card.kind === "updating" ? (
          <Button disabled size="sm">
            Updating…
          </Button>
        ) : null}
      </div>
    </section>
  );
};
