"use client";

import { useEffect, useMemo, useRef } from "react";

import { Effect, Fiber, Ref } from "effect";

import { useShellSource, useShellStatus } from "../frame";
import { useNodeSwitch } from "../node-switch";
import { useFleetHealth } from "../settings/machines";

import { hostAttentionOf } from "./items";
import {
  attentionCountOf,
  attentionLayer,
  type AttentionSnapshot,
  notifyChanges,
} from "./notices";
import { keepTabCount } from "./title";

import type { AttentionItem } from "..";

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

/** The tab badge and browser notifications use the same open Inbox items and active fleet incidents. */
export const AttentionHost = ({
  go,
}: {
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
      hosts: [...(active?.values() ?? [])].map(hostAttentionOf),
      signedOut,
      ...(items === undefined || nodeKey === undefined
        ? {}
        : { sessions: { items, nodeKey } }),
    }),
    [active, items, nodeKey, signedOut],
  );
  useTabCount(attentionCountOf(snapshot));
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
