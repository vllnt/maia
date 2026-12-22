"use client";

import { type ReactNode, useId, useState } from "react";

import { cn } from "@vllnt/ui";
import { ArrowDown, ArrowUp, Eye, EyeOff, Trash2 } from "lucide-react";

import { STATE_WORDS } from "../../../words";
import {
  type Change,
  type ClientConfig,
  DEFAULT_HUES,
  DENSITIES,
  describeChange,
  FONTS,
  type HistoryEntry,
  hueOf,
  HUES,
  needsOf,
  RADII,
  RAIL_WIDTH,
  type RailSection,
  SESSION_STATUSES,
  SLOTS,
  STATUS_KEYS,
  type Widget,
} from "../document";

import { useCustomize } from "./use-customize";

const TEXT = "text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
const META =
  "text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-secondary))]";
const CAPS =
  "text-[length:var(--shell-fs-caps)] font-[var(--shell-fw-semibold)] uppercase leading-[var(--shell-lh-meta)] tracking-[var(--shell-caps-tracking)] text-[oklch(var(--shell-text-secondary))]";
const FOCUS =
  "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";
const FIELD = cn(
  "h-8 min-w-0 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-2 text-[oklch(var(--shell-text-primary))] dark:[color-scheme:dark]",
  TEXT,
  FOCUS,
);
const BUTTON = cn(
  "inline-flex h-8 shrink-0 items-center justify-center gap-x-1.5 rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] px-2.5 text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))] disabled:opacity-40 disabled:hover:bg-transparent",
  TEXT,
  FOCUS,
);
const BUTTON_ON =
  "border-[oklch(var(--shell-text-primary))] bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary))]";
const ICON_BUTTON = cn(BUTTON, "w-8 px-0");
const ROW =
  "flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1.5 px-3 py-1.5";
const SURFACE =
  "divide-y divide-[oklch(var(--shell-divider))] overflow-hidden rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))]";

const NAMES = {
  agents: "Agents",
  amber: "Amber",
  blue: "Blue",
  comfortable: "Comfortable",
  compact: "Compact",
  done: STATE_WORDS.finished,
  failed: STATE_WORDS.failed,
  goals: "Tasks",
  green: "Green",
  grey: "Grey",
  idle: STATE_WORDS.ready,
  inbox: "Inbox",
  mono: "Mono",
  "needs-you": "Needs you",
  needsYou: "Needs you",
  orange: "Orange",
  pink: "Pink",
  rail: "Sidebar, top",
  "rail-foot": "Sidebar, bottom",
  red: "Red",
  round: "Round",
  routines: "Routines",
  running: STATE_WORDS.working,
  sans: "Sans",
  soft: "Soft",
  square: "Square",
  teal: "Teal",
  unread: "Unread",
  violet: "Violet",
} as const;

type Stage = (changes: readonly Change[]) => void;

const Group = ({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) => (
  <section className="flex flex-col gap-y-1.5">
    <h3 className={CAPS}>{title}</h3>
    <div className={SURFACE}>{children}</div>
  </section>
);

/** One choice from a short list, as pressed buttons: the pressed one is the document's value. */
const Choice = <TValue extends keyof typeof NAMES>({
  label,
  onPick,
  options,
  value,
}: {
  readonly label: string;
  readonly onPick: (value: TValue) => void;
  readonly options: readonly TValue[];
  readonly value: TValue;
}) => (
  <div className={ROW}>
    <span className={cn(TEXT, "min-w-0 flex-1")}>{label}</span>
    <span aria-label={label} className="flex gap-x-1" role="group">
      {options.map((option) => (
        <button
          aria-pressed={option === value}
          className={cn(BUTTON, option === value && BUTTON_ON)}
          key={option}
          onClick={() => {
            onPick(option);
          }}
          type="button"
        >
          {NAMES[option]}
        </button>
      ))}
    </span>
  </div>
);

const Pick = <TValue extends keyof typeof NAMES>({
  label,
  onPick,
  options,
  value,
}: {
  readonly label: string;
  readonly onPick: (value: TValue) => void;
  readonly options: readonly TValue[];
  readonly value: TValue;
}) => (
  <select
    aria-label={label}
    className={FIELD}
    onChange={(event) => {
      const picked = options.find((option) => option === event.target.value);
      if (picked !== undefined) onPick(picked);
    }}
    value={value}
  >
    {options.map((option) => (
      <option key={option} value={option}>
        {NAMES[option]}
      </option>
    ))}
  </select>
);

const ThemeGroup = ({
  config: { theme },
  stage,
}: {
  readonly config: ClientConfig;
  readonly stage: Stage;
}) => (
  <Group title="Theme">
    <Choice
      label="Density"
      onPick={(density) => {
        stage([{ density, kind: "set-density" }]);
      }}
      options={DENSITIES}
      value={theme.density}
    />
    <Choice
      label="Corners"
      onPick={(radius) => {
        stage([{ kind: "set-radius", radius }]);
      }}
      options={RADII}
      value={theme.radius}
    />
    <Choice
      label="Font"
      onPick={(font) => {
        stage([{ font, kind: "set-font" }]);
      }}
      options={FONTS}
      value={theme.font}
    />
    {STATUS_KEYS.map((status) => (
      <div className={ROW} key={status}>
        <span
          aria-hidden="true"
          className={cn("size-2 shrink-0 rounded-full", STATUS_DOT[status])}
        />
        <span className={cn(TEXT, "min-w-0 flex-1")}>
          {NAMES[status]}
          {hueOf(theme, status) === DEFAULT_HUES[status] ? null : (
            <span className={cn(META, "ml-2")}>changed</span>
          )}
        </span>
        <Pick
          label={`${NAMES[status]} colour`}
          onPick={(hue) => {
            stage([{ hue, kind: "set-status-hue", status }]);
          }}
          options={HUES}
          value={hueOf(theme, status)}
        />
      </div>
    ))}
  </Group>
);

/** The shell's own status variables: a dot here shows what the shell shows. */
const STATUS_DOT = {
  done: "bg-[oklch(var(--status-done))]",
  failed: "bg-[oklch(var(--status-failed))]",
  needsYou: "bg-[oklch(var(--status-needs-you))]",
  running: "bg-[oklch(var(--status-ring))]",
  unread: "bg-[oklch(var(--status-unread))]",
} as const;

const SectionRow = ({
  at,
  hidden,
  last,
  section,
  stage,
}: {
  readonly at: number;
  readonly hidden: boolean;
  readonly last: boolean;
  readonly section: RailSection;
  readonly stage: Stage;
}) => {
  const name = NAMES[section];
  const move = (to: number) => () => {
    stage([{ kind: "move-rail-section", section, to }]);
  };
  return (
    <li className={ROW}>
      <span
        className={cn(
          TEXT,
          "min-w-0 flex-1",
          hidden && "line-through opacity-60",
        )}
      >
        {name}
      </span>
      <button
        aria-label={`Move ${name} up`}
        className={ICON_BUTTON}
        disabled={at === 0}
        onClick={move(at - 1)}
        type="button"
      >
        <ArrowUp aria-hidden="true" className="size-3.5" />
      </button>
      <button
        aria-label={`Move ${name} down`}
        className={ICON_BUTTON}
        disabled={last}
        onClick={move(at + 1)}
        type="button"
      >
        <ArrowDown aria-hidden="true" className="size-3.5" />
      </button>
      <button
        aria-label={`${hidden ? "Show" : "Hide"} ${name}`}
        aria-pressed={hidden}
        className={ICON_BUTTON}
        onClick={() => {
          stage([
            { hidden: !hidden, kind: "set-rail-section-hidden", section },
          ]);
        }}
        type="button"
      >
        {hidden ? (
          <EyeOff aria-hidden="true" className="size-3.5" />
        ) : (
          <Eye aria-hidden="true" className="size-3.5" />
        )}
      </button>
    </li>
  );
};

const SidebarGroup = ({
  config: {
    layout: { rail },
  },
  stage,
}: {
  readonly config: ClientConfig;
  readonly stage: Stage;
}) => {
  const widthId = useId();
  return (
    <Group title="Sidebar">
      <ul className="divide-y divide-[oklch(var(--shell-divider))]">
        {rail.sections.map((section, at) => (
          <SectionRow
            at={at}
            hidden={rail.hidden.includes(section)}
            key={section}
            last={at === rail.sections.length - 1}
            section={section}
            stage={stage}
          />
        ))}
      </ul>
      <div className={ROW}>
        <label className={cn(TEXT, "min-w-0 flex-1")} htmlFor={widthId}>
          <span>Width</span>
          <span className={cn(META, "ml-2")}>
            {rail.width === undefined
              ? "as dragged"
              : `${String(rail.width)} px`}
          </span>
        </label>
        <input
          className="w-32 accent-[oklch(var(--shell-text-primary))]"
          id={widthId}
          max={RAIL_WIDTH.maximum}
          min={RAIL_WIDTH.minimum}
          onChange={(event) => {
            stage([
              { kind: "set-rail-width", width: Number(event.target.value) },
            ]);
          }}
          step={8}
          type="range"
          value={rail.width ?? 264}
        />
        <button
          className={BUTTON}
          disabled={rail.width === undefined}
          onClick={() => {
            stage([{ kind: "set-rail-width" }]);
          }}
          type="button"
        >
          Clear
        </button>
      </div>
    </Group>
  );
};

const WidgetRow = ({
  stage,
  widget,
}: {
  readonly stage: Stage;
  readonly widget: Widget;
}) => {
  const update = (fields: Partial<Pick<Widget, "slot" | "view">>) => {
    stage([{ id: widget.id, kind: "update-widget", ...fields }]);
  };
  return (
    <li className={ROW}>
      <span className="min-w-0 flex-1">
        <span className={cn(TEXT, "block truncate")}>{widget.title}</span>
        <span className={cn(META, "block truncate")}>
          Reads {needsOf(widget).join(", ")}
        </span>
      </span>
      <select
        aria-label={`${widget.title}: view`}
        className={FIELD}
        onChange={(event) => {
          update({
            view:
              event.target.value === "list"
                ? { kind: "list", max: 5 }
                : { kind: "count" },
          });
        }}
        value={widget.view.kind}
      >
        <option value="count">Count</option>
        <option value="list">List</option>
      </select>
      <Pick
        label={`${widget.title}: place`}
        onPick={(slot) => {
          update({ slot });
        }}
        options={SLOTS}
        value={widget.slot}
      />
      <button
        aria-label={`Remove ${widget.title}`}
        className={ICON_BUTTON}
        onClick={() => {
          stage([{ id: widget.id, kind: "remove-widget" }]);
        }}
        type="button"
      >
        <Trash2 aria-hidden="true" className="size-3.5" />
      </button>
    </li>
  );
};

const SESSION_TITLES = {
  done: `${STATE_WORDS.finished} Sessions`,
  failed: `${STATE_WORDS.failed} Sessions`,
  idle: `${STATE_WORDS.ready} Sessions`,
  "needs-you": "Sessions waiting on you",
  running: `${STATE_WORDS.working} Sessions`,
  unread: "Unread Sessions",
} as const;

const WidgetGroup = ({
  config: { widgets },
  stage,
}: {
  readonly config: ClientConfig;
  readonly stage: Stage;
}) => {
  const [status, setStatus] =
    useState<(typeof SESSION_STATUSES)[number]>("running");
  const id = `sessions-${status}`;
  return (
    <Group title="Widgets">
      {widgets.length === 0 ? null : (
        <ul className="divide-y divide-[oklch(var(--shell-divider))]">
          {widgets.map((widget) => (
            <WidgetRow key={widget.id} stage={stage} widget={widget} />
          ))}
        </ul>
      )}
      <div className={ROW}>
        <span className={cn(TEXT, "min-w-0 flex-1")}>Sessions</span>
        <Pick
          label="Sessions to show"
          onPick={setStatus}
          options={SESSION_STATUSES}
          value={status}
        />
        <button
          className={BUTTON}
          disabled={widgets.some((widget) => widget.id === id)}
          onClick={() => {
            stage([
              {
                kind: "add-widget",
                widget: {
                  data: { source: "sessions", status: [status] },
                  id,
                  size: { desktop: "tile", phone: "line", tablet: "tile" },
                  slot: "rail",
                  title: SESSION_TITLES[status],
                  view: { kind: "count" },
                },
              },
            ]);
          }}
          type="button"
        >
          Add
        </button>
      </div>
    </Group>
  );
};

const EXAMPLES = [
  "make the sidebar denser",
  "blue for running Sessions",
  "add a list of my failed Sessions",
] as const;

/** The requests a person can try with one press. */
const Examples = ({ onAsk }: { readonly onAsk: (request: string) => void }) => (
  <>
    {EXAMPLES.map((example, at) => (
      <span key={example}>
        {at === 0 ? null : ", "}
        <button
          className={cn("underline underline-offset-2", FOCUS)}
          onClick={() => {
            onAsk(example);
          }}
          type="button"
        >
          {example}
        </button>
      </span>
    ))}
  </>
);

/** Why the last request changed nothing. */
const Refusal = ({ text }: { readonly text: string }) => (
  <p
    className={cn(
      META,
      "rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--status-failed))] px-3 py-2 text-[oklch(var(--shell-text-primary))]",
    )}
    role="alert"
  >
    {text}
  </p>
);

/** Ask in words: the proposer answers with typed changes, which preview like any other. */
const AskGroup = ({
  busy,
  onAsk,
  refusal,
}: {
  readonly busy: boolean;
  readonly onAsk: (request: string) => void;
  readonly refusal?: string;
}) => {
  const [request, setRequest] = useState("");
  const hintId = useId();
  return (
    <section className="flex flex-col gap-y-1.5">
      <h3 className={CAPS}>Ask</h3>
      <form
        className="flex gap-x-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (request.trim() === "") return;
          onAsk(request);
          setRequest("");
        }}
      >
        <input
          aria-describedby={hintId}
          aria-label="Describe a change"
          className={cn(FIELD, "flex-1")}
          maxLength={500}
          onChange={(event) => {
            setRequest(event.target.value);
          }}
          placeholder="Describe a change"
          type="text"
          value={request}
        />
        <button className={cn(BUTTON, BUTTON_ON)} disabled={busy} type="submit">
          Preview
        </button>
      </form>
      <p className={META} id={hintId}>
        Try: <Examples onAsk={onAsk} />. You keep or discard the preview.
      </p>
      {refusal === undefined ? null : <Refusal text={refusal} />}
    </section>
  );
};

const entryLine = ({ by, changes, request }: HistoryEntry): string =>
  `${by === "assistant" ? "Asked" : "You"}: ${request ?? changes.map(describeChange).join("; ")}`;

const HistoryGroup = ({
  history,
  isDefault,
  onReset,
  onUndo,
}: {
  readonly history: readonly HistoryEntry[];
  readonly isDefault: boolean;
  readonly onReset: () => void;
  readonly onUndo: () => void;
}) => (
  <Group title="History">
    {history.length === 0 ? (
      <p className={cn(ROW, META)}>No kept change yet.</p>
    ) : (
      <ol className="divide-y divide-[oklch(var(--shell-divider))]">
        {[...history.entries()]
          .slice(-5)
          .reverse()
          .map(([at, entry]) => (
            <li className={cn(ROW, META)} key={at}>
              <span className="min-w-0 flex-1 truncate">
                {entryLine(entry)}
              </span>
            </li>
          ))}
      </ol>
    )}
    <div className={cn(ROW, "justify-end")}>
      <button
        className={BUTTON}
        disabled={history.length === 0}
        onClick={onUndo}
        type="button"
      >
        Undo last change
      </button>
      <button
        className={BUTTON}
        disabled={isDefault}
        onClick={onReset}
        type="button"
      >
        Reset to default
      </button>
    </div>
  </Group>
);

/**
 * The Customise controls: ask in words, or set the theme, the sidebar and the
 * widgets by hand. Every control stages a typed change, so the shell behind
 * shows it at once and the preview bar offers Keep or Discard; nothing here
 * saves by itself.
 */
export const CustomizePanel = () => {
  const { config, state, store } = useCustomize();
  const stage: Stage = (changes) => {
    store?.stage(changes);
  };
  return (
    <div
      className="flex flex-col gap-y-4 font-[family-name:var(--shell-font-sans)] text-[oklch(var(--shell-text-primary))]"
      data-customize-panel=""
    >
      <AskGroup
        busy={state.busy}
        onAsk={(request) => {
          store?.propose(request);
        }}
        {...(state.refusal === undefined ? {} : { refusal: state.refusal })}
      />
      <ThemeGroup config={config} stage={stage} />
      <SidebarGroup config={config} stage={stage} />
      <WidgetGroup config={config} stage={stage} />
      <HistoryGroup
        history={state.saved.history}
        isDefault={
          state.saved.history.length === 0 && state.draft === undefined
        }
        onReset={() => {
          stage([{ kind: "reset" }]);
        }}
        onUndo={() => {
          store?.undo();
        }}
      />
    </div>
  );
};
