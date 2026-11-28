"use client";

import { useState } from "react";

import { cn, HoverCard, HoverCardContent, HoverCardTrigger } from "@vllnt/ui";

import { AsciiSpinner } from "../ascii";
import {
  CAPS,
  type HereNow,
  hereNowLabelOf,
  hereNowOf,
  type Principal,
  PrincipalAvatar,
  secondLineOf,
} from "../people";

export type HereNowStripProps = {
  readonly className?: string;
  /** The most faces before "+N"; default 3. */
  readonly max?: number;
  /** Everyone who could be here (the viewer left out); the strip keeps those here now. */
  readonly principals: readonly Principal[];
};

const META =
  "truncate text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";

const Row = ({ principal }: { readonly principal: Principal }) => (
  <li className="flex h-10 items-center gap-x-2.5 px-2">
    <PrincipalAvatar
      presence={principal.kind === "person"}
      principal={principal}
      size="md"
    />
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate text-[length:var(--shell-fs-row)] font-[var(--shell-fw-medium)] text-[oklch(var(--shell-text-primary))]">
        {principal.name}
      </span>
      <span className={META}>{principal.doing ?? secondLineOf(principal)}</span>
    </span>
    {principal.agentState === "working" ? (
      <AsciiSpinner label="Working" motion="run" />
    ) : null}
  </li>
);

const Faces = ({ here }: { readonly here: HereNow }) => (
  <>
    <span aria-hidden="true" className="flex shrink-0 items-center">
      {here.faces.map((principal, index) => (
        <PrincipalAvatar
          className={index === 0 ? undefined : "-ml-1.5"}
          key={principal.id}
          principal={principal}
          ringed
          size="stack"
        />
      ))}
      {here.extra > 0 ? (
        <span className="ml-1 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] px-1 text-[0.5625rem] font-[var(--shell-fw-semibold)] tabular-nums text-[oklch(var(--shell-text-secondary))]">
          +{here.extra}
        </span>
      ) : null}
    </span>
    {here.working.length > 0 ? (
      <span className="inline-flex shrink-0 items-center gap-x-1 text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
        <AsciiSpinner
          label={`${String(here.working.length)} working`}
          motion="run"
        />
        <span aria-hidden="true" className="tabular-nums">
          {here.working.length}
        </span>
      </span>
    ) : null}
  </>
);

const HereList = ({
  here,
  label,
}: {
  readonly here: HereNow;
  readonly label: string;
}) => (
  <>
    <div className={cn(CAPS, "flex h-7 items-center justify-between px-2")}>
      <span>Here now</span>
      <span className="tabular-nums">{here.all.length}</span>
    </div>
    <ul aria-label={label}>
      {here.all.map((principal) => (
        <Row key={principal.id} principal={principal} />
      ))}
    </ul>
    <p
      className={cn(
        META,
        "border-t border-[oklch(var(--shell-divider))] px-2 py-1.5",
      )}
    >
      Agents only · this Node keeps no presence of people yet
    </p>
  </>
);

/**
 * "Here now" (owner decision 32): overlapping faces, "+N", and the Agents
 * working now with a running spinner; hover or press lists everyone and
 * what they do. Presence is information, never authority. It shows Agents
 * alone until the Node keeps presence (R-MP6). The Project chat header and the Session
 * header place it.
 */
export const HereNowStrip = ({
  className,
  max = 3,
  principals,
}: HereNowStripProps) => {
  const [open, setOpen] = useState(false);
  const here = hereNowOf(principals, max);
  const label = hereNowLabelOf(here);
  if (here.all.length === 0)
    return <span className={cn(META, "px-1", className)}>Just you here</span>;
  return (
    <HoverCard
      closeDelay={120}
      onOpenChange={setOpen}
      open={open}
      openDelay={150}
    >
      <HoverCardTrigger asChild>
        <button
          aria-expanded={open}
          aria-label={label}
          className={cn(
            "inline-flex h-7 shrink-0 items-center gap-x-2 rounded-[var(--radius-control)] px-1.5 outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]",
            className,
          )}
          onClick={() => {
            setOpen(!open);
          }}
          type="button"
        >
          <Faces here={here} />
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        align="end"
        className="w-72 rounded-[var(--radius-surface)] border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-1"
      >
        <HereList here={here} label={label} />
      </HoverCardContent>
    </HoverCard>
  );
};
