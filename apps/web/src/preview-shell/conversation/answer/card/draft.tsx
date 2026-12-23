"use client";

import {
  createContext,
  type ReactNode,
  use,
  useCallback,
  useMemo,
  useState,
} from "react";

/** A question card's unsent answer: the row the person picked and the words they typed. */
export type AnswerDraft = { readonly row?: number; readonly typed: string };

type DraftChange = (draft: AnswerDraft) => AnswerDraft;

type AnswerDrafts = {
  readonly change: (key: string, next: DraftChange) => void;
  readonly drafts: ReadonlyMap<string, AnswerDraft>;
};

const EMPTY: AnswerDraft = { typed: "" };

const DraftsContext = createContext<AnswerDrafts | undefined>(undefined);

/**
 * Keeps each question card's unsent answer by the request it answers, above
 * the parts of a conversation that come and go: the card moves from the
 * empty conversation into the transcript when the first messages arrive,
 * and a pick made before then stays picked.
 */
export const AnswerDraftsProvider = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, AnswerDraft>>(
    () => new Map(),
  );
  const change = useCallback((key: string, next: DraftChange) => {
    setDrafts((current) =>
      new Map(current).set(key, next(current.get(key) ?? EMPTY)),
    );
  }, []);
  const value = useMemo(() => ({ change, drafts }), [change, drafts]);
  return <DraftsContext value={value}>{children}</DraftsContext>;
};

/**
 * A card's unsent answer and the setters of its row and words: kept by `key`
 * under an `AnswerDraftsProvider`, or by the card alone where it has no key
 * or no provider.
 */
export const useAnswerDraft = (key: string | undefined) => {
  const kept = use(DraftsContext);
  const [own, setOwn] = useState<AnswerDraft>(EMPTY);
  const change = (next: DraftChange) => {
    if (kept === undefined || key === undefined) setOwn(next);
    else kept.change(key, next);
  };
  const { row, typed } =
    kept === undefined || key === undefined
      ? own
      : (kept.drafts.get(key) ?? EMPTY);
  return {
    row,
    setRow: (next: number) => {
      change((draft) => ({ ...draft, row: next }));
    },
    setTyped: (next: string) => {
      change((draft) => ({ ...draft, typed: next }));
    },
    typed,
  };
};
