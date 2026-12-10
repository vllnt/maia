"use client";

import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { ChevronDown, ChevronUp, Search, X } from "lucide-react";

import { TOUCH_TARGET } from "../../../rows";
import type { ConversationMessage } from "../..";
import type {
  FindRead,
  HistoryFindReader,
  HistoryMatchPage,
} from "../../frame";
import { activeLayer, onWindowKeyDown } from "../../frame";

import {
  contextStartOf,
  type HistoryMatch,
  hitOf,
  holdsMatch,
  nextMatch,
  pageOf,
} from "./state";

type HistoryFindSearch = ReturnType<HistoryFindReader["search"]> | undefined;
type HistoryFindContext = ReturnType<HistoryFindReader["around"]> | undefined;

const LOADING = { status: "loading" } as const;
const idle = () => LOADING;
const noop = () => {
  // An unopened find bar has no read to stop.
};
const ignore = () => noop;

const useRead = <T,>(resource: FindRead<T> | undefined) =>
  useSyncExternalStore(
    resource?.subscribe ?? ignore,
    resource?.current ?? idle,
    idle,
  );

type Outcome<T> = ReturnType<typeof useRead<T>>;

const faultOf = <T,>(outcome: Outcome<T>, settled: boolean) => {
  if (outcome.status === "failed") return outcome.fault;
  return outcome.status === "ready" && !settled
    ? outcome.refreshFault
    : undefined;
};

/** The bar's status line and the action that recovers from a fault, if any. */
const statusOf = ({
  around,
  context,
  found,
  hit,
  outcome,
  position,
  search,
  total,
}: {
  readonly around: Outcome<readonly ConversationMessage[]>;
  readonly context: HistoryFindContext;
  readonly found: boolean;
  readonly hit?: HistoryMatch;
  readonly outcome: Outcome<HistoryMatchPage>;
  readonly position: number;
  readonly search: HistoryFindSearch;
  readonly total: number;
}): { readonly retry?: () => void; readonly status: string } => {
  if (search === undefined) return { status: "" };
  const searchFault = faultOf(outcome, false);
  if (searchFault !== undefined)
    return { retry: search.refresh, status: searchFault };
  if (outcome.status === "loading") return { status: "Searching…" };
  if (total === 0) return { status: "No matches" };
  const contextFault = faultOf(around, found);
  if (contextFault !== undefined)
    return {
      ...(context === undefined ? {} : { retry: context.refresh }),
      status: contextFault,
    };
  if (hit === undefined || (around.status === "ready" && !found))
    return {
      retry: () => {
        search.refresh();
        context?.refresh();
      },
      status: "History changed. Search again.",
    };
  return {
    status: found
      ? `${String(position + 1)} of ${String(total)}`
      : "Loading message…",
  };
};

/** The messages around a hit the live transcript does not hold. */
const useAround = (
  reader: HistoryFindReader | undefined,
  hit: HistoryMatch | undefined,
  loaded: boolean,
) => {
  const contextStart =
    loaded || hit === undefined ? undefined : contextStartOf(hit.messageIndex);
  const context = useMemo(
    () =>
      contextStart === undefined || reader === undefined
        ? undefined
        : reader.around(contextStart),
    [contextStart, reader],
  );
  const around = useRead(context);
  const older =
    around.status === "ready" &&
    hit !== undefined &&
    holdsMatch(around.value, hit)
      ? around.value
      : undefined;
  return { around, context, older };
};

const useMatches = (
  reader: HistoryFindReader | undefined,
  live: readonly ConversationMessage[],
  { position, query }: { readonly position: number; readonly query: string },
) => {
  const offset = pageOf(position);
  const search = useMemo(
    () =>
      query === "" || reader === undefined
        ? undefined
        : reader.search(query, offset),
    [offset, query, reader],
  );
  const outcome = useRead(search);
  const page = outcome.status === "ready" ? outcome.value : undefined;
  const total = page?.total ?? 0;
  const hit = page === undefined ? undefined : hitOf(page, position);
  const loaded = hit !== undefined && holdsMatch(live, hit);
  const { around, context, older } = useAround(reader, hit, loaded);
  const found = loaded || older !== undefined;
  return {
    ...statusOf({
      around,
      context,
      found,
      hit,
      outcome,
      position,
      search,
      total,
    }),
    canStep: page !== undefined && total > 1,
    hit: found ? hit : undefined,
    messages: older ?? live,
    older: older !== undefined,
    total,
  };
};

const selectSearch = (id: string) => {
  const field = document.querySelector(`#${CSS.escape(id)}`);
  if (field instanceof HTMLInputElement) {
    field.focus();
    field.select();
  }
};

const useFindFocus = (
  fieldId: string,
  {
    available,
    visible,
  }: { readonly available: boolean; readonly visible: boolean },
  show: () => void,
) => {
  useEffect(() => {
    if (!available) return;
    return onWindowKeyDown((event) => {
      if (
        event.defaultPrevented ||
        activeLayer() !== undefined ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "f"
      )
        return;
      event.preventDefault();
      show();
      selectSearch(fieldId);
    });
  }, [available, fieldId, show]);
  useEffect(() => {
    if (visible) selectSearch(fieldId);
  }, [fieldId, visible]);
};

export const useFind = (
  reader: HistoryFindReader | undefined,
  live: readonly ConversationMessage[],
) => {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [position, setPosition] = useState(0);
  const available = reader !== undefined;
  const visible = open && available;
  const query = visible ? text.trim() : "";
  const show = useCallback(() => {
    setOpen(true);
  }, []);
  const fieldId = useId();
  const buttonId = useId();
  useFindFocus(fieldId, { available, visible }, show);
  const { total, ...matches } = useMatches(reader, live, { position, query });
  const close = () => {
    setOpen(false);
    setPosition(0);
    document
      .querySelector<HTMLButtonElement>(`#${CSS.escape(buttonId)}`)
      ?.focus();
  };
  const step = (direction: -1 | 1) => {
    if (matches.canStep) setPosition(nextMatch(position, direction, total));
  };
  return {
    ...matches,
    available,
    buttonId,
    change: (value: string) => {
      setPosition(0);
      setText(value);
    },
    close,
    fieldId,
    open: visible,
    query,
    show: () => {
      show();
      selectSearch(fieldId);
    },
    step,
    text,
  };
};

type Find = ReturnType<typeof useFind>;

const ACTION = `inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[oklch(var(--shell-text-secondary))] outline-none hover:bg-[oklch(var(--shell-row-hover))] focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))] disabled:opacity-40 ${TOUCH_TARGET}`;

export const FindButton = ({ find }: { readonly find: Find }) =>
  find.available ? (
    <button
      aria-expanded={find.open}
      aria-keyshortcuts="Control+F Meta+F"
      aria-label="Find in Session"
      className={ACTION}
      id={find.buttonId}
      onClick={() => {
        find.show();
      }}
      title="Find in Session"
      type="button"
    >
      <Search aria-hidden="true" size={16} />
    </button>
  ) : null;

const handleFindKey = (event: KeyboardEvent<HTMLInputElement>, find: Find) => {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    find.close();
  } else if (event.key === "Enter") {
    event.preventDefault();
    find.step(event.shiftKey ? -1 : 1);
  }
};

const FindField = ({ find }: { readonly find: Find }) => (
  <input
    aria-label="Search Session history"
    className="h-8 min-w-0 flex-1 rounded-md border border-[oklch(var(--shell-composer-border))] bg-[oklch(var(--shell-composer-bg))] px-2 text-[length:var(--shell-fs-body)] outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--shell-text-primary))]"
    id={find.fieldId}
    maxLength={256}
    onChange={(event) => {
      find.change(event.currentTarget.value);
    }}
    onKeyDown={(event) => {
      handleFindKey(event, find);
    }}
    placeholder="Find in Session"
    type="search"
    value={find.text}
  />
);

export const FindBar = ({ find }: { readonly find: Find }) =>
  find.open ? (
    <div
      aria-label="Find in Session"
      className="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 border-b border-[oklch(var(--shell-divider))] px-3 py-1"
      role="search"
    >
      <FindField find={find} />
      <span
        className="max-w-[9rem] break-words text-right text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]"
        role="status"
      >
        {find.status}
      </span>
      {find.retry === undefined ? null : (
        <button
          className={`${ACTION} w-auto px-2`}
          onClick={() => {
            find.retry?.();
          }}
          type="button"
        >
          Retry
        </button>
      )}
      <button
        aria-label="Previous match"
        className={ACTION}
        disabled={!find.canStep}
        onClick={() => {
          find.step(-1);
        }}
        type="button"
      >
        <ChevronUp aria-hidden="true" size={16} />
      </button>
      <button
        aria-label="Next match"
        className={ACTION}
        disabled={!find.canStep}
        onClick={() => {
          find.step(1);
        }}
        type="button"
      >
        <ChevronDown aria-hidden="true" size={16} />
      </button>
      <button
        aria-label="Close find"
        className={ACTION}
        onClick={() => {
          find.close();
        }}
        type="button"
      >
        <X aria-hidden="true" size={16} />
      </button>
    </div>
  ) : null;
