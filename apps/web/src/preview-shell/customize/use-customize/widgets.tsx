"use client";

import { useId, useState } from "react";

import { cn } from "@vllnt/ui";
import { ArrowDown, ArrowUp, Eye, EyeOff, Trash2 } from "lucide-react";

import { STATE_WORDS } from "../../../words";
import {
  type ClientConfig,
  needsOf,
  RAIL_WIDTH,
  type RailSection,
  SESSION_STATUSES,
  SLOTS,
  type Widget,
} from "../document";

import {
  BUTTON,
  FIELD,
  Group,
  ICON_BUTTON,
  META,
  NAMES,
  Pick,
  ROW,
  type Stage,
  TEXT,
} from "./parts";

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

export const SidebarGroup = ({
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

export const WidgetGroup = ({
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
