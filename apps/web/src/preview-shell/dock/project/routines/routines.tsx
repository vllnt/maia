import { useEffect, useRef, useState } from "react";

import { ROUTINE_STATE_TONE } from "@maiaos/client-core/status-tone";
import { Button, cn } from "@vllnt/ui";
import {
  CalendarClock,
  CircleSlash,
  Clock3,
  Pause,
  Play,
  Plus,
  Radio,
  Repeat,
  Zap,
} from "lucide-react";

import { ShellLink } from "../../../navigation";
import { FlowDialog, FlowOutcome } from "../../../node-flow";
import { routineChange, ROUTINES_ANCHOR } from "../../../routines";
import { TONE_TEXT } from "../../../settings";
import type { AgentView, HomeRoutines, RoutineView } from "../..";
import {
  FOCUS_RING,
  HOVER,
  META_TEXT,
  MUTED,
  PAD_X,
  PRIMARY,
  ROW_TEXT,
  StatusGlyph,
} from "../../panes";
import { routineDetailOf, routineStateWordsOf } from "../section";
import { HomeSection } from "../section";

const SCHEDULE_GLYPH = {
  cron: CalendarClock,
  event: Radio,
  interval: Repeat,
  once: Clock3,
} as const;

const ACTION_BUTTON =
  "h-11 w-11 shrink-0 text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-composer-bg))] hover:text-[oklch(var(--shell-text-primary))] md:h-7 md:w-7";

type LineProps = {
  /** The name of the Agent each fire runs, when Home lists it. */
  readonly agent?: string;
  /** The Routine's own page; its name links there. */
  readonly href?: string;
  readonly routine: RoutineView;
};

const nameClassOf = (routine: RoutineView) =>
  cn(
    ROW_TEXT,
    "truncate font-[var(--shell-fw-medium)]",
    routine.state === "disabled" ? MUTED : PRIMARY,
  );

/**
 * Pause or resume, and run now, through the Node (`routine.pause`,
 * `routine.resume`, `routine.run.preview` then a confirmation); a disabled
 * Routine offers neither. The Node's receipt or refusal shows under the row.
 */
const RowActions = ({ routine }: { readonly routine: RoutineView }) => {
  const flow = routineChange.useChange();
  if (routine.state === "disabled") return null;
  const paused = routine.state === "paused";
  const ToggleGlyph = paused ? Play : Pause;
  const busy =
    flow.state.step === "previewing" || flow.state.step === "confirming";
  return (
    <>
      <span className="flex shrink-0 items-center gap-x-0.5">
        <Button
          aria-label={`${paused ? "Resume" : "Pause"} ${routine.name}`}
          className={ACTION_BUTTON}
          disabled={busy}
          onClick={() => {
            flow.ask({
              kind: paused ? "resume" : "pause",
              routineId: routine.id,
            });
          }}
          size="icon"
          title={paused ? "Resume" : "Pause"}
          type="button"
          variant="ghost"
        >
          <ToggleGlyph
            aria-hidden="true"
            className="h-3.5 w-3.5"
            strokeWidth={1.5}
          />
        </Button>
        <Button
          aria-label={`Run ${routine.name} now`}
          className={ACTION_BUTTON}
          disabled={busy || paused}
          onClick={() => {
            flow.ask({ kind: "run", routineId: routine.id });
          }}
          size="icon"
          title={paused ? "Resume it first" : "Run now"}
          type="button"
          variant="ghost"
        >
          <Zap aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
        </Button>
      </span>
      <FlowOutcome
        className="basis-full pb-1 pl-[1.625rem]"
        state={flow.state}
      />
      <FlowDialog controls={flow} label="Confirm" />
    </>
  );
};

const RoutineLine = ({ agent, href, routine }: LineProps) => {
  const Glyph =
    routine.state === "disabled"
      ? CircleSlash
      : SCHEDULE_GLYPH[routine.schedule.kind];
  return (
    <li
      className={cn(
        HOVER,
        "flex min-h-[var(--shell-thread-row-h)] flex-wrap items-center gap-x-3 rounded-[var(--radius-control)] px-[var(--shell-thread-row-pad-x)]",
      )}
    >
      <Glyph
        aria-hidden="true"
        className={cn(
          "h-3.5 w-3.5 shrink-0",
          TONE_TEXT[ROUTINE_STATE_TONE[routine.state]],
        )}
        strokeWidth={1.5}
      />
      <span className="flex min-w-0 flex-1 flex-col">
        {href === undefined ? (
          <span className={nameClassOf(routine)} title={routine.name}>
            {routine.name}
          </span>
        ) : (
          <ShellLink
            className={cn(
              nameClassOf(routine),
              FOCUS_RING,
              "rounded-[var(--radius-control)] hover:underline",
            )}
            href={href}
            title={routine.name}
          >
            {routine.name}
          </ShellLink>
        )}
        {/* Beside the cut-off name, not in it: inside, it sits past the name's end, off the window. */}
        <span className="sr-only">, {routineStateWordsOf(routine)}</span>
        <span
          className={cn(META_TEXT, "truncate")}
          title={routineDetailOf(routine, agent)}
        >
          {routineDetailOf(routine, agent)}
        </span>
      </span>
      {routine.lastRun === undefined ? null : (
        <span
          className={cn(
            META_TEXT,
            "flex shrink-0 items-center gap-x-1 tabular-nums",
          )}
        >
          <StatusGlyph status={routine.lastRun.status} />
          {routine.lastRun.age} ago
        </span>
      )}
      <RowActions routine={routine} />
    </li>
  );
};

/** The Routines Home shows before "Show all". */
export const ROUTINES_FOLD = 5;

const NEW_LINK = cn(
  FOCUS_RING,
  "inline-flex h-7 items-center gap-x-1 rounded-[var(--radius-control)] px-2 text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-medium)] normal-case tracking-normal text-[oklch(var(--shell-text-secondary))] hover:bg-[oklch(var(--shell-composer-bg))] hover:text-[oklch(var(--shell-text-primary))]",
);

const NewRoutineLink = ({ href }: { readonly href: string }) => (
  <ShellLink className={NEW_LINK} href={href}>
    <Plus aria-hidden="true" className="h-3.5 w-3.5" strokeWidth={1.5} />
    New Routine
  </ShellLink>
);

/** "Show all N" past the fold, and "Show fewer" once open; a Page's live block folds the same way. */
export const FoldToggle = ({
  onToggle,
  open,
  total,
}: {
  readonly onToggle: () => void;
  readonly open: boolean;
  readonly total: number;
}) => (
  <button
    className={cn(META_TEXT, FOCUS_RING, HOVER, PAD_X, "h-8 w-full text-left")}
    onClick={onToggle}
    type="button"
  >
    {open ? "Show fewer" : `Show all ${String(total)}`}
  </button>
);

/** Scrolls the section into view when the address names it (`#routines`, from `p/<id>/routines`). */
const useRevealOnAnchor = () => {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (globalThis.location.hash === `#${ROUTINES_ANCHOR}`)
      ref.current?.scrollIntoView({ block: "start" });
  }, []);
  return ref;
};

/**
 * The Routines on Home, the one place for a Project's Routines: each with
 * its schedule, Agent, next fire and last run, pause, resume and run now
 * through the Node, folded past five; "New Routine" in the heading and in
 * the empty state.
 */
export const RoutinesSection = ({
  agents,
  routines: { hrefOf, list, more = false, newHref },
}: {
  /** The Agents Home lists, to name the Agent of each Routine. */
  readonly agents: readonly AgentView[];
  readonly routines: HomeRoutines;
}) => {
  const [showAll, setShowAll] = useState(false);
  const ref = useRevealOnAnchor();
  const shown = showAll ? list : list.slice(0, ROUTINES_FOLD);
  return (
    <HomeSection
      action={
        newHref === undefined ? undefined : <NewRoutineLink href={newHref} />
      }
      count={more ? `${String(list.length)}+` : list.length}
      id={ROUTINES_ANCHOR}
      ref={ref}
      title="Routines"
    >
      {list.length === 0 ? (
        <div className={cn(PAD_X, "flex flex-col items-start gap-y-2")}>
          <p className={META_TEXT}>No Routines yet.</p>
          {newHref === undefined ? null : <NewRoutineLink href={newHref} />}
        </div>
      ) : (
        <ul className={PAD_X}>
          {shown.map((routine) => (
            <RoutineLine
              agent={agents.find(({ id }) => id === routine.agentId)?.name}
              key={routine.id}
              routine={routine}
              {...(hrefOf === undefined ? {} : { href: hrefOf(routine.id) })}
            />
          ))}
        </ul>
      )}
      {list.length > ROUTINES_FOLD ? (
        <FoldToggle
          onToggle={() => {
            setShowAll(!showAll);
          }}
          open={showAll}
          total={list.length}
        />
      ) : null}
    </HomeSection>
  );
};
