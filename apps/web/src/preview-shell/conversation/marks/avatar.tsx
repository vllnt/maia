import type { ExecutorKind } from "../..";
import { ExecutorIcon } from "../../executor-icon";

import { ExecutorMark } from "./executor-mark";

/**
 * What the header shows before the name: a Project's or Agent's initial, or a
 * Session's executor. With the protocol `executorId` the tile draws the
 * executor's own logo; without it, the neutral shape.
 */
export type HeaderMark =
  | {
      readonly executor: ExecutorKind;
      readonly executorId?: string;
      readonly kind: "executor";
    }
  | { readonly initial: string; readonly kind: "initial" };

/** A neutral square with a hairline; colour belongs to status alone. */
const TILE =
  "inline-flex h-[1.375rem] w-[1.375rem] shrink-0 items-center justify-center rounded-[0.375rem] border border-[oklch(var(--shell-divider))] bg-[oklch(var(--shell-bubble-bg))] text-[length:var(--shell-fs-meta)] font-[var(--shell-fw-semibold)] leading-none text-[oklch(var(--shell-text-primary))]";

const Face = ({ mark }: { readonly mark: HeaderMark }) => {
  if (mark.kind === "initial") return mark.initial;
  return mark.executorId === undefined ? (
    <ExecutorMark className="h-3.5 w-3.5" kind={mark.executor} />
  ) : (
    <ExecutorIcon decorative executorId={mark.executorId} size={14} />
  );
};

/** The 22 px header tile (radius 6). */
export const HeaderTile = ({ mark }: { readonly mark: HeaderMark }) => (
  <span aria-hidden="true" className={TILE}>
    <Face mark={mark} />
  </span>
);
