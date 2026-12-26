"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { cn } from "@vllnt/ui";

import { runInBrowser, useStoredText } from "../../../../browser-store";
import type { SwitchTarget } from "../../..";
import { TONE_TEXT } from "../../../settings";
import type { PickerColumn } from "../rules";
import {
  type Favorite,
  FAVORITES_KEY,
  favoritesOf,
  rememberFavorites,
} from "../rules";
import {
  choose,
  DEFAULT_MODEL,
  effortSection,
  executorIn,
  type PickerChange,
  type PickerSection,
  type PickerSummary,
} from "../rules";

import {
  FAVORITES_TAB,
  harnessesOf,
  type ModelRow,
  modelsOf,
  optionId,
  type PickerContext,
  sectionOf,
  visibleModels,
} from "./columns";
import { OtherModelField, WorktreeFields } from "./fields";
import { EffortBar, FooterPopover, FooterSection } from "./footer";
import { modelDigits, modelKeyOf, plainKey } from "./keys";
import {
  CONTROL,
  HarnessTabs,
  ModelList,
  ModelSearch,
  NOTE,
} from "./panel-columns";

export type PickerActions = {
  readonly onChange: (change: PickerChange) => void;
  readonly onSwitch?: (target: SwitchTarget) => void;
};

export type PickerPanelProps = PickerActions &
  PickerContext & {
    readonly accessConfirmation: ReactNode;
    readonly at: PickerColumn;
    readonly focusOnOpen: boolean;
    readonly onClose: () => void;
    readonly onQuery: (query: string) => void;
    readonly query: string;
    readonly sections: readonly PickerSection[];
    readonly summary: PickerSummary;
  };

const modelChange = (row: ModelRow): PickerChange => ({
  executor: row.target.executor,
  kind: "model",
  value: row.target.model,
});

const usePickerFocus = (
  { at, focusOnOpen }: PickerPanelProps,
  activeId?: string,
) => {
  const searchRef = useRef<HTMLInputElement>(null);
  const effortRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(focusOnOpen && at === "effort" ? 1 : 0);
  useEffect(() => {
    if (!focusOnOpen && step === 0) return;
    const button = effortRef.current?.querySelector<HTMLButtonElement>(
      'button[tabindex="0"]',
    );
    (step === 0 ? searchRef.current : (button ?? searchRef.current))?.focus();
  }, [focusOnOpen, step]);
  useEffect(() => {
    if (activeId === undefined) return;
    const option = document.querySelector(`#${CSS.escape(activeId)}`);
    const viewport = option?.closest<HTMLElement>("[data-model-scroll]");
    if (option == null || viewport == null) return;
    const bounds = viewport.getBoundingClientRect();
    const row = option.getBoundingClientRect();
    viewport.scrollTop +=
      Math.min(0, row.top - bounds.top) +
      Math.max(0, row.bottom - bounds.bottom);
  }, [activeId]);
  return {
    effortRef,
    focusEffort: () => {
      setStep((previous) => previous + 1);
    },
    searchRef,
  };
};

const useFavorites = () => {
  const stored = useStoredText(FAVORITES_KEY);
  const [saved, setSaved] = useState<ReadonlyMap<string, Favorite>>();
  const favorites = saved ?? favoritesOf(stored);
  const onFavorite = (row: ModelRow) => {
    if (!row.listed) return;
    const next = new Map(favorites);
    if (!next.delete(row.id)) next.set(row.id, row.target);
    setSaved(favoritesOf(runInBrowser(rememberFavorites(next))));
  };
  return { favorites, onFavorite };
};

const useModelRows = (props: PickerPanelProps) => {
  const { choice, onQuery, onSwitch, phase, query, sections } = props;
  const base = useId();
  const [browsing, setBrowsing] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [wanted, setWanted] = useState<string>();
  const favorite = useFavorites();
  const canSwitch = phase === "started" && onSwitch !== undefined;
  const harnesses = harnessesOf(sections, canSwitch);
  const tab =
    browsing ??
    (harnesses.some(({ value }) => value === choice.executor)
      ? choice.executor
      : FAVORITES_TAB);
  const all = modelsOf(props, harnesses, { canSwitch, sections });
  const { hidden, rows } = visibleModels(all, {
    expanded,
    favorites: favorite.favorites,
    query,
    tab,
  });
  const enabled = rows.map(({ item }) => !item.disabled);
  const cursor =
    [
      rows.findIndex(({ id }) => id === wanted),
      rows.findIndex(({ item }) => item.checked),
      enabled.indexOf(true),
    ].find((index) => index >= 0) ?? -1;
  const row = rows[cursor];
  const handleQuery = (value: string) => {
    setWanted(undefined);
    onQuery(value);
  };
  const handleTab = (id: string) => {
    setBrowsing(id);
    setExpanded(false);
    handleQuery("");
    if (
      phase === "new" &&
      id !== choice.executor &&
      harnesses.some((item) => item.value === id && !item.disabled)
    )
      props.onChange({ kind: "executor", value: id });
  };
  return {
    enabled,
    handleQuery,
    handleTab,
    harnesses,
    list: {
      ...favorite,
      activeId: row === undefined ? undefined : optionId(base, row),
      base,
      digits: modelDigits(enabled),
      global: query.trim() !== "" || tab === FAVORITES_TAB,
      rows,
    },
    more: { expanded, hidden, setExpanded },
    preview:
      row?.id === wanted && row?.item.checked === false ? row : undefined,
    selection: { cursor, setBrowsing, setWanted, tab },
  };
};

const usePanel = (props: PickerPanelProps) => {
  const { changeable, choice, onChange, onClose, options, phase, sections } =
    props;
  const model = useModelRows(props);
  const { enabled, handleQuery, list, preview, selection } = model;
  const { cursor, setBrowsing, setWanted, tab } = selection;
  const focus = usePickerFocus(props, list.activeId);
  const effortFor = (next: typeof choice) =>
    effortSection(executorIn(options, next.executor), next, {
      changeable: changeable?.effort === true,
      phase,
    });
  const handlePick = (row: ModelRow) => {
    if (row.item.disabled) return;
    if (row.switches) {
      onClose();
      const { model, ...harness } = row.target;
      props.onSwitch?.(model === DEFAULT_MODEL ? harness : row.target);
      return;
    }
    const change = modelChange(row);
    onChange(change);
    if (
      phase === "started" ||
      effortFor(choose(choice, options, change)) === undefined
    )
      onClose();
    else {
      if (row.target.executor !== choice.executor && tab !== FAVORITES_TAB)
        setBrowsing(undefined);
      handleQuery("");
      focus.focusEffort();
    }
  };
  const handleKeys = (event: KeyboardEvent<HTMLElement>) => {
    if (!plainKey(event)) return;
    const key = modelKeyOf(event.key, {
      active: cursor,
      digits: list.digits,
      enabled,
      inSearch: event.currentTarget === focus.searchRef.current,
    });
    const row = key === undefined ? undefined : list.rows[key.index];
    if (key === undefined || row === undefined) return;
    event.preventDefault();
    if (key.kind === "move") setWanted(row.id);
    else if (key.kind === "pick") handlePick(row);
    else list.onFavorite(row);
  };
  const effort =
    preview === undefined
      ? sectionOf(sections, "effort")
      : effortFor(choose(choice, options, modelChange(preview)));
  return {
    ...focus,
    ...model,
    effort,
    effortEnabled: preview === undefined,
    handleKeys,
    list: { ...list, onKeys: handleKeys, onPick: handlePick },
    tab,
  };
};

type PickerContentsProps = PickerPanelProps & {
  readonly panel: ReturnType<typeof usePanel>;
};

const ModelControls = ({
  choice,
  onChange,
  onClose,
  panel,
  query,
  sections,
}: PickerContentsProps) => {
  const { effort, effortEnabled, effortRef, tab } = panel;
  const other =
    tab === choice.executor && query.trim() === ""
      ? sectionOf(sections, "model")?.other
      : undefined;
  return (
    <>
      {effort === undefined ? null : (
        <EffortBar
          enabled={effortEnabled}
          groupRef={effortRef}
          onPick={(item) => {
            onChange({ kind: "effort", value: item.value });
            onClose();
          }}
          section={effort}
        />
      )}
      {other === undefined ? null : (
        <details key={choice.executor} open={other.value !== ""}>
          <summary className={cn(CONTROL, "w-fit cursor-pointer px-2")}>
            Other model
          </summary>
          <OtherModelField onChange={onChange} other={other} />
        </details>
      )}
    </>
  );
};

const ModelRows = ({ choice, panel, query }: PickerContentsProps) => {
  const { harnesses, list, more, tab } = panel;
  const { expanded, hidden, setExpanded } = more;
  const reason = harnesses.find(
    ({ disabled, value }) =>
      value === tab && value !== choice.executor && disabled,
  )?.reason;
  return (
    <>
      {reason === undefined ? null : <p className={NOTE}>{reason}</p>}
      <ModelList {...list} />
      {list.rows.length > 0 ? null : (
        <p className={NOTE}>
          {tab === FAVORITES_TAB && query.trim() === ""
            ? "Star a model to keep it here."
            : "No matching models"}
        </p>
      )}
      {hidden === 0 ? null : (
        <button
          aria-expanded={expanded}
          className={cn(CONTROL, "self-start px-2")}
          onClick={() => {
            setExpanded(!expanded);
          }}
          type="button"
        >
          {expanded ? "Show fewer" : `Show more (${String(hidden)})`}
        </button>
      )}
    </>
  );
};

const PickerFooter = ({
  accessConfirmation,
  choice,
  onChange,
  sections,
  summary,
}: PickerPanelProps) => {
  const access = sectionOf(sections, "permission");
  const checkout = sectionOf(sections, "checkout");
  const more = sections.filter(
    ({ id }) =>
      id === "machine" || id === "fanOut" || id === "tools" || id === "mcp",
  );
  if (
    access === undefined &&
    checkout === undefined &&
    more.length === 0 &&
    summary.hostMode === undefined
  )
    return null;
  return (
    <div className="order-4 border-t border-[oklch(var(--shell-divider))] pt-1">
      <div className="flex flex-wrap items-center gap-x-1">
        {access === undefined ? null : (
          <FooterPopover
            label={`Access · ${access.items.find(({ checked }) => checked)?.label ?? "Maia sandbox"}`}
            name="Access"
          >
            {accessConfirmation}
          </FooterPopover>
        )}
        {summary.hostMode === undefined || access !== undefined ? null : (
          <p className={cn(NOTE, TONE_TEXT["needs-you"])}>
            On the host · {summary.hostMode}
          </p>
        )}
        {checkout === undefined ? null : (
          <select
            aria-label="Checkout"
            className={cn(CONTROL, "min-h-8 bg-[oklch(var(--popover))] px-2")}
            onChange={(event) => {
              onChange({ kind: "checkout", value: event.target.value });
            }}
            value={choice.checkout ?? "local"}
          >
            <option value="local">Local</option>
            <option value="worktree">Worktree</option>
          </select>
        )}
        {more.length === 0 ? null : (
          <FooterPopover label="More…">
            {more.map((section) => (
              <FooterSection
                key={section.id}
                onChange={onChange}
                section={section}
              />
            ))}
          </FooterPopover>
        )}
      </div>
      {checkout === undefined || choice.checkout !== "worktree" ? null : (
        <WorktreeFields onChange={onChange} worktree={choice} />
      )}
    </div>
  );
};

export const PickerPanel = (props: PickerPanelProps) => {
  const { query } = props;
  const panel = usePanel(props);
  const {
    handleKeys,
    handleQuery,
    handleTab,
    harnesses,
    list,
    searchRef,
    tab,
  } = panel;
  const { activeId, base } = list;
  return (
    <div className="flex flex-col gap-y-2 p-2">
      <HarnessTabs base={base} onTab={handleTab} rows={harnesses} tab={tab} />
      <ModelSearch
        activeId={activeId}
        base={base}
        inputRef={searchRef}
        onKeys={handleKeys}
        onQuery={handleQuery}
        query={query}
      />
      <div
        aria-labelledby={`${base}-tab-${tab}`}
        className="order-3 flex flex-col gap-y-1"
        id={`${base}-tab-panel`}
        role="tabpanel"
      >
        <ModelRows {...props} panel={panel} />
        <ModelControls {...props} panel={panel} />
      </div>
      <PickerFooter {...props} />
    </div>
  );
};
