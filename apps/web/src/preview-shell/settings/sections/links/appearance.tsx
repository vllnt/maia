"use client";

import { cn } from "@vllnt/ui";
import { useTheme } from "next-themes";

import {
  setMeterVisibility,
  useMeterVisibility,
} from "../../../../browser-store";
import { CustomizePanel } from "../../../customize";
import {
  Block,
  type Choice,
  DEFAULT_THEME,
  MEDIUM,
  META_TEXT,
  Notice,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  THEME_CHOICES,
  type ThemeChoice,
  themeOf,
} from "../..";

/**
 * One choice from a short list, as native radio buttons: the arrow keys move
 * between them and a screen reader hears the group's name and the choice.
 */
const ChoiceGroup = <TId extends string>({
  choices,
  label,
  name,
  onChange,
  value,
}: {
  readonly choices: readonly Choice<TId>[];
  readonly label: string;
  readonly name: string;
  readonly onChange: (id: TId) => void;
  readonly value: TId;
}) => (
  <div
    aria-label={label}
    className="divide-y divide-[oklch(var(--shell-divider))]"
    role="radiogroup"
  >
    {choices.map(({ detail, id, label: choice }) => (
      <label
        className={cn(
          "flex cursor-pointer items-start gap-x-3 px-4 py-2.5 hover:bg-[oklch(var(--shell-row-hover))] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-[oklch(var(--shell-text-secondary))]",
          "group-data-[density=compact]/settings:py-1.5",
        )}
        key={id}
      >
        <input
          checked={value === id}
          className="mt-0.5 size-4 shrink-0 accent-[oklch(var(--shell-text-primary))]"
          name={name}
          onChange={() => {
            onChange(id);
          }}
          type="radio"
          value={id}
        />
        <span className="min-w-0">
          <span className={cn("block", ROW_TEXT, MEDIUM, PRIMARY)}>
            {choice}
          </span>
          <span className={cn("block", META_TEXT, SECONDARY)}>{detail}</span>
        </span>
      </label>
    ))}
  </div>
);

/**
 * The theme, and under it the Customise panel, which holds the density with
 * the rest of a person's interface. Both stay in this browser; neither goes
 * to the Node.
 */
export const AppearanceSection = () => {
  const { setTheme, theme } = useTheme();
  const meters = useMeterVisibility();
  return (
    <>
      <Notice>
        Saved in this browser only. A setting that follows you to your other
        devices needs a place on the Node, which does not exist yet.
      </Notice>
      <Block title="Theme">
        <ChoiceGroup
          choices={THEME_CHOICES}
          label="Theme"
          name="theme"
          onChange={(choice: ThemeChoice) => {
            setTheme(choice);
          }}
          value={meters === "unknown" ? DEFAULT_THEME : themeOf(theme)}
        />
      </Block>
      <Block title="Resource meters">
        <label
          className={cn(
            ROW_TEXT,
            PRIMARY,
            "flex min-h-11 cursor-pointer items-center gap-3 px-4",
          )}
        >
          <input
            checked={meters === "on"}
            disabled={meters === "unknown"}
            onChange={(event) => {
              setMeterVisibility(event.target.checked ? "on" : "off");
            }}
            type="checkbox"
          />
          <span>Show CPU, memory and disk meters</span>
        </label>
      </Block>
      <section aria-label="Customise">
        <CustomizePanel />
      </section>
    </>
  );
};
