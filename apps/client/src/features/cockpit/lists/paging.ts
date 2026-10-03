import { useCallback, useMemo, useState } from "react";

import {
  fitPageSize,
  type ListQuery,
  pageLabel,
  pageWindow,
  rangeLabel,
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
  const [height, setHeight] = useState(0);
  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setHeight(event.nativeEvent.layout.height);
  }, []);
  return {
    handleLayout,
    rows: fitPageSize(height - reserve * LIST_ROW_PITCH, LIST_ROW_PITCH),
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
 * One page of `items` for the URL's page and the rows that fit, with the
 * previous and next actions the pagination and the keyboard share.
 */
export const usePaged = <TItem>(
  items: readonly TItem[],
  query: ListQuery,
  rows: number,
) => {
  const pages = pageWindow({
    page: query.page - 1,
    pageSize: rows,
    total: items.length,
  });
  const { end, start } = pages;
  const visible = useMemo(() => items.slice(start, end), [end, items, start]);
  return {
    ...usePageTurns(query, pages),
    pageText: pageLabel(pages),
    rangeText: rangeLabel(pages),
    visible,
  };
};
