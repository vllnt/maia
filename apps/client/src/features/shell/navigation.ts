import { useMemo } from "react";

import {
  type AppRoute,
  type ListQuery,
  listQueryParameters,
  routePath,
} from "@maiaos/client-core/navigation";
import { router } from "expo-router";

import { platformHistory } from "../../platform";

/** Every search parameter a list may set; unset ones clear from the URL. */
const LIST_KEYS = ["page", "q", "state"] as const;

export type Navigation = {
  /** Back through history, or to `parent` when there is none. */
  readonly back: (parent: AppRoute) => void;
  readonly forward: () => void;
  readonly go: (route: AppRoute, query?: Partial<ListQuery>) => void;
  /**
   * Replaces the list state in place: typing a search or turning a page
   * does not stack history entries.
   */
  readonly setList: (query: Partial<ListQuery>) => void;
};

const setList = (query: Partial<ListQuery>) => {
  const next = listQueryParameters(query);
  router.setParams(
    Object.fromEntries(LIST_KEYS.map((key) => [key, next[key]])),
  );
};

/** The router behind the routes the client-core route model names. */
export const useNavigation = (): Navigation =>
  useMemo(
    () => ({
      back: (parent) => {
        if (router.canGoBack()) router.back();
        else router.replace(routePath(parent));
      },
      forward: platformHistory.forward,
      go: (route, query) => {
        router.push(routePath(route, query));
      },
      setList,
    }),
    [],
  );
