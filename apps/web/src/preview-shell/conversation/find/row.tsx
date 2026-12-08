"use client";

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";

import { highlightIn, revealMatch } from "./highlight";
import type { HistoryMatch } from "./state";

export const FindRow = ({
  children,
  hit,
  query,
  text,
}: {
  readonly children: ReactNode;
  readonly hit?: HistoryMatch;
  readonly query: string;
  readonly text: string;
}) => {
  const row = useRef<HTMLDivElement>(null);
  const excerpt = useRef<HTMLParagraphElement>(null);
  const [fallback, setFallback] = useState<HistoryMatch>();
  useLayoutEffect(() => {
    const element = row.current;
    if (element === null) return;
    const { active, clear } = highlightIn(element, {
      hit,
      query,
      source: text,
    });
    setFallback(active === undefined ? hit : undefined);
    if (hit !== undefined) {
      const move = requestAnimationFrame(() => {
        revealMatch(excerpt.current ?? element, active);
      });
      return () => {
        cancelAnimationFrame(move);
        clear();
      };
    }
    return clear;
  }, [hit, query, text]);

  return (
    <div data-find-current={hit === undefined ? undefined : ""} ref={row}>
      {children}
      {fallback === undefined || fallback !== hit ? null : (
        <p
          className="mt-2 break-words text-[length:var(--shell-fs-meta)]"
          ref={excerpt}
        >
          {fallback.before}
          <mark>{fallback.match}</mark>
          {fallback.after}
        </p>
      )}
    </div>
  );
};
