import { cn } from "@vllnt/ui";

import type { Presence, Principal } from "./model";

/** The ◆ that marks an Agent everywhere: avatars, mention chips, rows. */
export const AGENT_GLYPH = "◆";

/** `stack` is the 20 px face of an overlapping strip: one character, so the face beside it never covers a letter. */
export type AvatarSize = "md" | "sm" | "stack";

const BOX: Readonly<Record<AvatarSize, string>> = {
  md: "h-6 w-6 text-[0.625rem]",
  sm: "h-[1.125rem] w-[1.125rem] text-[0.5625rem]",
  stack: "h-5 w-5 text-[0.5625rem]",
};

/** What a face writes: the initials, or the first letter in a stack. */
const lettersOf = (principal: Principal, size: AvatarSize) =>
  size === "stack" ? principal.initials.charAt(0) : principal.initials;

const FACE =
  "inline-flex shrink-0 select-none items-center justify-center border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-bubble-bg))] font-[var(--shell-fw-semibold)] leading-none text-[oklch(var(--shell-text-primary))]";

const PRESENCE_WORD: Readonly<Record<Presence, string>> = {
  away: "away",
  here: "here now",
  offline: "offline",
};

/** A green dot for here now, a hollow ring for away, nothing for offline. */
const PresenceMark = ({ presence }: { readonly presence: Presence }) =>
  presence === "offline" ? null : (
    <span
      aria-hidden="true"
      className={cn(
        "absolute -bottom-px -right-px h-2 w-2 rounded-full border border-[oklch(var(--shell-canvas))]",
        presence === "here"
          ? "bg-[oklch(var(--status-done))]"
          : "bg-[oklch(var(--shell-canvas))] ring-1 ring-inset ring-[oklch(var(--status-ring))]",
      )}
    />
  );

/** The accessible name of an avatar: "Sam Okafor, here now", "Release manager, Agent". */
export const avatarLabelOf = (principal: Principal, withPresence: boolean) => {
  const kind =
    principal.kind === "agent"
      ? ", Agent"
      : principal.kind === "team"
        ? ", Team"
        : "";
  return `${principal.name}${kind}${withPresence ? `, ${PRESENCE_WORD[principal.presence]}` : ""}`;
};

/** What a person's or Agent's face writes: initials, or the ◆ glyph with the Agent's initial at the medium size. */
const Writing = ({
  agent,
  principal,
  size,
}: {
  readonly agent: boolean;
  readonly principal: Principal;
  readonly size: AvatarSize;
}) =>
  agent ? (
    <>
      <span className={size === "stack" ? "text-[1em]" : "text-[0.75em]"}>
        {AGENT_GLYPH}
      </span>
      {size === "md" ? principal.initials.charAt(0) : null}
    </>
  ) : (
    lettersOf(principal, size)
  );

/**
 * A principal's face, monochrome: a person is round with initials, an Agent
 * is square with the ◆ glyph and its initial, a Team is a stacked pair.
 */
export const PrincipalAvatar = ({
  className,
  presence = false,
  principal,
  ringed = false,
  size = "sm",
}: {
  readonly className?: string;
  /** Shows the presence mark (green here now, ring away). */
  readonly presence?: boolean;
  readonly principal: Principal;
  /** A canvas-coloured ring, so overlapping faces stay apart in a stack. */
  readonly ringed?: boolean;
  readonly size?: AvatarSize;
}) => {
  const ring = ringed ? "ring-2 ring-[oklch(var(--shell-canvas))]" : "";
  const label = avatarLabelOf(principal, presence);
  if (principal.kind === "team")
    return (
      <span
        aria-label={label}
        className={cn("relative inline-flex shrink-0", BOX[size], className)}
        role="img"
      >
        <span
          aria-hidden="true"
          className={cn(
            FACE,
            "absolute left-[3px] top-[-3px] h-full w-full rounded-[var(--radius-control)] bg-[oklch(var(--shell-canvas))]",
          )}
        />
        <span
          aria-hidden="true"
          className={cn(
            FACE,
            "relative h-full w-full rounded-[var(--radius-control)]",
            ring,
          )}
        >
          {lettersOf(principal, size)}
        </span>
      </span>
    );
  const agent = principal.kind === "agent";
  return (
    <span
      aria-label={label}
      className={cn("relative inline-flex shrink-0", BOX[size], className)}
      role="img"
    >
      <span
        aria-hidden="true"
        className={cn(
          FACE,
          "h-full w-full",
          ring,
          agent ? "gap-px rounded-[var(--radius-control)]" : "rounded-full",
        )}
      >
        <Writing agent={agent} principal={principal} size={size} />
      </span>
      {presence ? <PresenceMark presence={principal.presence} /> : null}
    </span>
  );
};
