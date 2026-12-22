import { canSee, KIND_WORD, MENTION_GLYPHS } from "../../../mentions";

import { segmentsOf } from "./segments";
import type { MentionSource } from "./source";

const CHIP =
  "inline-flex max-w-[16rem] items-center gap-x-1 rounded-[var(--radius-control)] border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-bubble-bg))] px-1.5 text-[length:var(--shell-fs-meta)] leading-[1.125rem] text-[oklch(var(--shell-text-primary))]";

/**
 * The mentions the draft names, as chips above the field: the text stays the
 * message, the chips show who and what it reaches. A target the person may
 * not see never turns into a chip.
 */
export const DraftChips = ({
  draft,
  source,
}: {
  readonly draft: string;
  readonly source: MentionSource;
}) => {
  const visible = source.candidates.filter(({ scope }) =>
    canSee(source.viewer, scope),
  );
  const named = segmentsOf(draft, visible).flatMap((segment) =>
    segment.kind === "mention" ? [segment] : [],
  );
  if (named.length === 0) return null;
  return (
    <ul
      aria-label="Mentioned in this message"
      className="m-0 flex list-none flex-wrap gap-1 p-0 px-1"
    >
      {named.map(({ at, target }) => (
        <li key={at}>
          <span className={CHIP} title={KIND_WORD[target.kind]}>
            <span
              aria-hidden="true"
              className="text-[oklch(var(--shell-text-muted))]"
            >
              {MENTION_GLYPHS[target.kind]}
            </span>
            <span className="truncate">{target.label}</span>
          </span>
        </li>
      ))}
    </ul>
  );
};
