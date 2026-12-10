/** Skip disabled choices and wrap at both ends of a model list or effort bar. */
export const nextIndex = (
  enabled: readonly boolean[],
  from: number,
  step: number,
) => {
  const count = enabled.length;
  const start = from < 0 ? (step > 0 ? -1 : 0) : from;
  return Array.from(
    { length: count },
    (_, moved) => (start + step * (moved + 1) + count * 2) % count,
  ).find((index) => enabled[index] === true);
};

export const isComposingKey = (event: {
  readonly isComposing: boolean;
  readonly keyCode: number;
}) => event.isComposing || event.keyCode === 229;

export const plainKey = (event: {
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly getModifierState: (key: "AltGraph") => boolean;
  readonly metaKey: boolean;
  readonly nativeEvent: {
    readonly isComposing: boolean;
    readonly keyCode: number;
  };
  readonly shiftKey: boolean;
}) =>
  !event.altKey &&
  !event.ctrlKey &&
  !event.metaKey &&
  !event.shiftKey &&
  !event.getModifierState("AltGraph") &&
  !isComposingKey(event.nativeEvent);

/** The same digits label, advertise and activate the visible enabled options. */
export const modelDigits = (enabled: readonly boolean[]) => {
  let number = 0;
  return enabled.map((canPick) =>
    canPick && number < 9 ? String(++number) : undefined,
  );
};

export const modelKeyOf = (
  key: string,
  {
    active,
    digits,
    enabled,
    inSearch,
  }: {
    active: number;
    digits: readonly (string | undefined)[];
    enabled: readonly boolean[];
    inSearch: boolean;
  },
) => {
  const digit = inSearch ? -1 : digits.indexOf(key);
  if (digit !== -1) return { index: digit, kind: "pick" } as const;
  if (key === "Enter" || (!inSearch && key === " "))
    return enabled[active] === true
      ? ({ index: active, kind: "pick" } as const)
      : undefined;
  if (!inSearch && key === "f" && active !== -1)
    return { index: active, kind: "favorite" } as const;
  const index = movementIndex(key, { active, enabled, inSearch });
  return index === undefined || index < 0
    ? undefined
    : ({ index, kind: "move" } as const);
};

const movementIndex = (
  key: string,
  {
    active,
    enabled,
    inSearch,
  }: {
    active: number;
    enabled: readonly boolean[];
    inSearch: boolean;
  },
) => {
  if (key === "ArrowDown") return nextIndex(enabled, active, 1);
  if (key === "ArrowUp") return nextIndex(enabled, active, -1);
  if (!inSearch && key === "Home") return enabled.indexOf(true);
  return !inSearch && key === "End" ? enabled.lastIndexOf(true) : undefined;
};
