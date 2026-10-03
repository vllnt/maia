import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  fitPageSize,
  type ListQuery,
  MIN_PAGE_SIZE,
  pageLabel,
  type PageWindow,
  pageWindow,
  rangeLabel,
  repage,
  updateListQuery,
} from "@maiaos/client-core/navigation";
import type { LayoutChangeEvent } from "react-native";

import { LIST_ROW_PITCH } from "../../../ui/molecules";
import { useCockpitContext } from "../provider";

/**
 * The list's measured height, so a page holds the rows that fit; `reserve`
 * keeps room for `reserve` row heights below them, such as the pagination.
 */
export const useFittedRows = (reserve = 0) => {
  const [height, setHeight] = useState<number>();
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setHeight(event.nativeEvent.layout.height);
  }, []);
  return {
    handleLayout,
    /** Absent until layout reports the list's space; nothing pages before. */
    rows:
      height === undefined
        ? undefined
        : fitPageSize(height - reserve * LIST_ROW_PITCH, LIST_ROW_PITCH),
  };
};

/** Previous and next for the page the URL names; absent at either end. */
const usePageTurns = (
  query: ListQuery,
  turns: {
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
    readonly page: number;
  },
) => {
  const { navigation } = useCockpitContext();
  const { hasNext, hasPrevious, page } = turns;
  return useMemo(() => {
    const turn = (next: number) => () => {
      navigation.setList(updateListQuery(query, { page: next }));
    };
    return {
      ...(hasNext ? { nextPage: turn(page + 2) } : {}),
      ...(hasPrevious ? { previousPage: turn(page) } : {}),
    };
  }, [hasNext, hasPrevious, navigation, page, query]);
};

/**
 * Keeps the URL's page canonical: a page past the end becomes the last one,
 * and when the rows that fit change, the page that still shows the first
 * visible item replaces the old one in place.
 */
const useCanonicalPage = (
  query: ListQuery,
  pages: PageWindow,
  measured: boolean,
) => {
  const { navigation } = useCockpitContext();
  const shown = useRef<PageWindow>(undefined);
  useEffect(() => {
    if (!measured) return;
    const before = shown.current;
    shown.current = pages;
    const page =
      before !== undefined && before.pageSize !== pages.pageSize
        ? repage(before, pages.pageSize) + 1
        : pages.page + 1;
    if (page !== query.page)
      navigation.setList(updateListQuery(query, { page }));
  }, [measured, navigation, pages, query]);
};

/**
 * One page of `items` for the URL's page and the rows that fit, with the
 * previous and next actions the pagination and the keyboard share. Before
 * layout reports the list's space it shows no rows, so a deep link never flashes the
 * wrong page.
 */
export const usePaged = <TItem>(
  items: readonly TItem[],
  query: ListQuery,
  rows?: number,
) => {
  const pages = useMemo(
    () =>
      pageWindow({
        page: query.page - 1,
        pageSize: rows ?? MIN_PAGE_SIZE,
        total: items.length,
      }),
    [items.length, query.page, rows],
  );
  useCanonicalPage(query, pages, rows !== undefined);
  const { end, start } = pages;
  const visible = useMemo(
    () => (rows === undefined ? [] : items.slice(start, end)),
    [end, items, rows, start],
  );
  const turns = usePageTurns(query, pages);
  return {
    ...(rows === undefined ? {} : turns),
    pageText: pageLabel(pages),
    rangeText: rangeLabel(pages),
    visible,
  };
};
