"use client";

import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

import { cn } from "@vllnt/ui";

import type { SwitchTarget } from "../..";
import { TONE_TEXT } from "../../settings";

import { panelLayoutOf, panelRowsOf } from "./columns";
import type { PickerColumn } from "./field-keys";
import { OtherModelField, WorktreeFields } from "./fields";
import {
  type PanelColumn,
  type PanelCursor,
  panelKeyOf,
  type PanelRows,
  startOf,
} from "./keys";
import {
  EffortList,
  FooterSection,
  HarnessRail,
  HEADING,
  ModelList,
  ModelSearch,
  NOTE,
  optionId,
} from "./panel-columns";
import {
  type PickerChange,
  type PickerSection,
  type PickerSummary,
  switchOf,
} from "./rules";
import type { WorktreeChoice } from "./worktree";

export type PickerActions = {
  readonly onChange: (change: PickerChange) => void;
  /** Carries a started Session to another executor or model (`session.switch`); absent hides "New Session with…". */
  readonly onSwitch?: (target: SwitchTarget) => void;
};

export type PickerPanelProps = PickerActions & {
  /** The column the panel opens at. */
  readonly at: PickerColumn;
  /**
   * Puts the focus in that column as the panel opens. The phone's sheet
   * waits for a key or a pick, so no keyboard rises over the lists.
   */
  readonly focusOnOpen: boolean;
  readonly modelTakesEffort: (model: string) => boolean;
  readonly onClose: () => void;
  readonly sections: readonly PickerSection[];
  readonly started: boolean;
  readonly summary: PickerSummary;
  /** The new worktree's fields, while "Run in" says New worktree; absent hides them. */
  readonly worktree?: WorktreeChoice;
};

/** The cursor, standing on a row the column can pick: a stale or unset one moves to the column's start. */
const settle = (cursor: PanelCursor, rows: PanelRows): PanelCursor =>
  cursor.column === "effort" && rows.effort.enabled.length === 0
    ? { column: "model", index: startOf(rows.model) }
    : rows[cursor.column].enabled[cursor.index] === true
      ? cursor
      : { column: cursor.column, index: startOf(rows[cursor.column]) };

/** The column after a pick: a harness leads to its models, a model to its efforts. */
const nextColumn = (from: PanelColumn): PanelColumn =>
  from === "harness" ? "model" : "effort";

/**
 * Scrolls the row into its list's view, the list alone: the page and the
 * sheet around it stay where they are.
 */
const keepInView = (option: Element | null) => {
  const list = option?.closest('[role="listbox"]');
  if (!(option instanceof HTMLElement) || !(list instanceof HTMLElement))
    return;
  const top = option.offsetTop;
  const bottom = top + option.offsetHeight;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (bottom > list.scrollTop + list.clientHeight)
    list.scrollTop = bottom - list.clientHeight;
};

/**
 * The focus that follows the cursor once a key or a pick steers it: into
 * the cursor's column, with its row in the list's view.
 */
const useFollowFocus = (
  base: string,
  { column, index }: PanelCursor,
  steered: boolean,
) => {
  const effortRef = useRef<HTMLDivElement>(null);
  const harnessRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!steered) return;
    const references = {
      effort: effortRef,
      harness: harnessRef,
      model: modelRef,
    };
    references[column].current?.focus({ preventScroll: true });
  }, [column, steered]);
  useEffect(() => {
    if (steered)
      keepInView(
        document.querySelector(`[id="${optionId(base, column, index)}"]`),
      );
  }, [base, column, index, steered]);
  return { effortRef, harnessRef, modelRef };
};

/**
 * The panel's state and keys: the search text, the cursor, the focus that
 * follows the cursor's column, and what a pick does. A switch row starts a
 * new Session and closes; an effort pick closes; any other pick moves on
 * to the next column, or closes when the model takes no effort.
 */
const usePanel = ({
  at,
  focusOnOpen,
  modelTakesEffort,
  onChange,
  onClose,
  onSwitch,
  sections,
  started,
}: Omit<PickerPanelProps, "summary" | "worktree">) => {
  const base = useId();
  const [query, setQuery] = useState("");
  const [wanted, setWanted] = useState<PanelCursor>({ column: at, index: -1 });
  const [steered, setSteered] = useState(focusOnOpen);
  const layout = panelLayoutOf(sections, query, onSwitch !== undefined);
  const rows = panelRowsOf(layout);
  const cursor = settle(wanted, rows);
  const focus = useFollowFocus(base, cursor, steered);
  const steer = (next: PanelCursor) => {
    setSteered(true);
    setWanted(next);
  };
  const pick = (from: PanelColumn, place: number, byKey = false) => {
    const row = layout.columns[from].rows[place];
    if (row === undefined || row.item.disabled) return;
    if (row.act === "switch") {
      onSwitch?.(switchOf(row.kind, row.item.value));
      onClose();
      return;
    }
    onChange({ kind: row.kind, value: row.item.value });
    const done =
      from === "effort" ||
      (from === "model" && (started || !modelTakesEffort(row.item.value)));
    if (done) onClose();
    else {
      setSteered(from !== "harness" || focusOnOpen || byKey);
      setWanted({ column: nextColumn(from), index: -1 });
    }
  };
  const onKeys = (event: KeyboardEvent<HTMLElement>) => {
    const key = panelKeyOf({
      cursor,
      inText: event.target instanceof HTMLInputElement,
      press: event,
      rows,
    });
    if (key === undefined) return;
    event.preventDefault();
    if (key.kind === "close") onClose();
    else if (key.kind === "pick")
      pick(key.cursor.column, key.cursor.index, true);
    else steer(key.cursor);
  };
  return {
    columnProps: {
      base,
      cursor,
      onColumnFocus: (column: PanelColumn) => {
        if (column !== cursor.column) setWanted({ column, index: -1 });
      },
      onKeys,
      onPick: pick,
    },
    ...focus,
    layout,
    query,
    setQuery,
  };
};

/** A started Session that runs with host authority says so where the access choice sits. */
const HostLine = ({ summary }: { readonly summary: PickerSummary }) =>
  summary.hostMode === undefined ? null : (
    <p className={cn(NOTE, TONE_TEXT["needs-you"])}>
      {`Access: on the host · ${summary.hostMode}. Runs as you on this machine, outside the Maia sandbox.`}
    </p>
  );

/**
 * The picker's panel, in the popover on a wide window and the bottom sheet
 * on a phone: the harness rail, the model search and list, the efforts the
 * model takes, and a footer with access and where the Session runs. A
 * model pick moves on to the efforts and an effort pick closes; Mod+1 to 9
 * picks a model; the arrows, Enter, Tab and Alt M or Alt E move between the
 * columns (`keys.ts`).
 */
export const PickerPanel = (props: PickerPanelProps) => {
  const { onChange, summary, worktree } = props;
  const {
    columnProps,
    effortRef,
    harnessRef,
    layout,
    modelRef,
    query,
    setQuery,
  } = usePanel(props);
  const { effort, harness, model } = layout.columns;
  return (
    <div className="flex min-h-0 flex-col">
      <div className="flex min-h-0 flex-col gap-3 p-2 md:grid md:grid-cols-[2.75rem_minmax(0,1fr)_9.5rem]">
        <HarnessRail
          {...columnProps}
          listRef={harnessRef}
          rows={harness.rows}
        />
        <div className="flex min-w-0 flex-col gap-y-1">
          <ModelSearch
            {...columnProps}
            inputRef={modelRef}
            onQuery={setQuery}
            query={query}
          />
          {model.note === undefined ? null : (
            <p className={NOTE}>{model.note}</p>
          )}
          <ModelList {...columnProps} rows={model.rows} />
          {layout.other === undefined ? null : (
            <OtherModelField onChange={onChange} other={layout.other} />
          )}
        </div>
        {effort.rows.length === 0 ? null : (
          <div className="flex min-w-0 flex-col gap-y-1">
            <span className={HEADING}>Effort</span>
            {effort.note === undefined ? null : (
              <p className={NOTE}>{effort.note}</p>
            )}
            <EffortList
              {...columnProps}
              listRef={effortRef}
              rows={effort.rows}
            />
          </div>
        )}
      </div>
      <div className="flex flex-col gap-y-2 border-t border-[oklch(var(--shell-divider))] p-2">
        <HostLine summary={summary} />
        {layout.footer.map((section) => (
          <FooterSection
            key={section.id}
            onChange={onChange}
            section={section}
          />
        ))}
        {worktree === undefined ? null : (
          <WorktreeFields onChange={onChange} worktree={worktree} />
        )}
      </div>
    </div>
  );
};
