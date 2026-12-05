"use client";

import { useEffect, useRef } from "react";

/** The longest title the Node takes (`session.rename`). */
const MAX_TITLE = 80;

/**
 * A Session's name as a field, focused and selected: Enter or leaving it
 * keeps the title, Escape keeps the old one. It hands back the new title,
 * or nothing when the title did not change.
 */
export const NameField = ({
  className,
  name,
  onDone,
}: {
  readonly className: string;
  readonly name: string;
  readonly onDone: (title?: string) => void;
}) => {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    field.current?.focus();
  }, []);
  const finish = (value?: string) => {
    if (done.current) return;
    done.current = true;
    const title = value?.trim();
    onDone(
      title === undefined || title === "" || title === name ? undefined : title,
    );
  };
  return (
    <input
      aria-label={`Rename ${name}`}
      className={`${className} rounded-[var(--radius-control)] border border-[oklch(var(--shell-divider))] bg-transparent px-1 outline-none focus-visible:border-[oklch(var(--shell-text-secondary))]`}
      defaultValue={name}
      maxLength={MAX_TITLE}
      onBlur={(event) => {
        finish(event.currentTarget.value);
      }}
      onFocus={(event) => {
        event.currentTarget.select();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          finish(event.currentTarget.value);
        }
        if (event.key === "Escape") {
          event.preventDefault();
          finish();
        }
      }}
      ref={field}
    />
  );
};
