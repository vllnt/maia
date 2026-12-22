"use client";

import { useEffect, useMemo, useRef } from "react";

import { Effect, Fiber, Ref } from "effect";

import type { AttentionItem } from "../..";
import { useShellBadge, useShellSource, useShellStatus } from "../../frame";
import { useNodeSwitch } from "../../node-switch";
import { useFleetHealth } from "../../settings/machines";

import { hostAttentionOf } from "./items";
import {
  attentionCountOf,
  attentionLayer,
  type AttentionSnapshot,
  notifyChanges,
} from "./notices";
import { keepTabCount } from "./title";

const useTabCount = (count: number) => {
  useEffect(() => {
    const fiber = Effect.runFork(
      keepTabCount(count).pipe(Effect.provide(attentionLayer)),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [count]);
};

/** A shell's app icon shows the same count as the tab; a browser has none. */
const useAppBadge = (count: number) => {
  const setBadge = useShellBadge();
  useEffect(() => {
    setBadge?.(count);
  }, [count, setBadge]);
};

/**
 * The tab and app badges and browser notifications use the same open Inbox
 * items and active fleet incidents. `focused` is the Session the page shows,
 * whose items never notify while the tab is in sight.
 */
export const AttentionHost = ({
  focused,
  go,
}: {
  readonly focused?: string | undefined;
  readonly go: (path: string) => void;
}) => {
  const source = useShellSource();
  const nodes = useNodeSwitch();
  const status = useShellStatus();
  const signedOut = status === "signed-out";
  const active = useFleetHealth()?.active;
  const items = source?.attention;
  const nodeKey = source?.nodeKey;
  const snapshot = useMemo<AttentionSnapshot>(
    () => ({
      focused,
      hosts: [...(active?.values() ?? [])].map(hostAttentionOf),
      signedOut,
      ...(items === undefined || nodeKey === undefined
        ? {}
        : { sessions: { items, nodeKey } }),
    }),
    [active, focused, items, nodeKey, signedOut],
  );
  const count = attentionCountOf(snapshot);
  useTabCount(count);
  useAppBadge(count);
  const last = useMemo(
    () => Ref.makeUnsafe<AttentionSnapshot>({ hosts: [] }),
    [],
  );
  const navigate = useRef<
    ((item: AttentionItem, origin?: string) => void) | null
  >(null);
  useEffect(() => {
    navigate.current = (item, origin) => {
      if (signedOut) return;
      const current = nodes?.current.key ?? nodeKey;
      if (origin === undefined || origin === current) go(item.href);
      else nodes?.onSelect(origin, { href: item.href });
    };
  }, [go, nodeKey, nodes, signedOut]);
  useEffect(
    () => () => {
      navigate.current = null;
    },
    [],
  );
  useEffect(() => {
    Effect.runFork(
      notifyChanges(last, snapshot, (item, origin) => {
        navigate.current?.(item, origin);
      }).pipe(Effect.provide(attentionLayer)),
    );
  }, [last, snapshot]);
  return null;
};
