"use client";

import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useState,
} from "react";

import {
  AlertDialogTrigger,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@vllnt/ui";

import {
  type PickerChange,
  type PickerItem,
  type PickerSection,
  sandboxExitOf,
} from "../rules";

import { nextIndex, plainKey } from "./keys";
import { ACTIVE, CONTROL, NOTE, SURFACE } from "./panel-columns";

const effortKeys =
  (choices: readonly boolean[]) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (!plainKey(event)) return;
    const step =
      event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (step === 0) return;
    const buttons = [...event.currentTarget.querySelectorAll("button")];
    const index = nextIndex(
      choices,
      buttons.indexOf(event.target as HTMLButtonElement),
      step,
    );
    if (index === undefined) return;
    event.preventDefault();
    buttons[index]?.focus();
  };

export const EffortBar = ({
  enabled,
  groupRef,
  onPick,
  section,
}: {
  readonly enabled: boolean;
  readonly groupRef: RefObject<HTMLDivElement | null>;
  readonly onPick: (item: PickerItem) => void;
  readonly section: PickerSection;
}) => {
  const [focused, setFocused] = useState<number>();
  const choices = section.items.map((item) => enabled && !item.disabled);
  const stop = [
    focused,
    section.items.findIndex(({ checked }) => checked),
    choices.indexOf(true),
  ].find((index) => index !== undefined && choices[index] === true);
  return (
    <div>
      <p className={NOTE}>
        Effort{section.note === undefined ? "" : ` · ${section.note}`}
      </p>
      <div
        aria-label="Effort"
        className="flex flex-wrap gap-0.5"
        onKeyDown={effortKeys(choices)}
        ref={groupRef}
        role="radiogroup"
        tabIndex={-1}
      >
        {section.items.map((item, index) => (
          <button
            aria-checked={item.checked}
            className={cn(
              CONTROL,
              "flex min-h-8 flex-auto flex-col items-center justify-center whitespace-nowrap border border-[oklch(var(--shell-divider))] px-1.5",
              item.checked && ACTIVE,
            )}
            disabled={!choices[index]}
            key={item.value}
            onClick={() => {
              onPick(item);
            }}
            onFocus={() => {
              setFocused(index);
            }}
            role="radio"
            tabIndex={index === stop ? 0 : -1}
            type="button"
          >
            {item.label}
            {item.reason === undefined ? null : (
              <span className="text-[length:var(--shell-fs-meta)] text-[oklch(var(--shell-text-secondary))]">
                {item.reason}
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};

export const FooterPopover = ({
  children,
  label,
  name = label,
}: {
  readonly children: ReactNode;
  readonly label: string;
  readonly name?: string;
}) => (
  <Popover>
    <PopoverTrigger className={cn(CONTROL, "min-h-8 shrink-0 px-2")}>
      {label}
    </PopoverTrigger>
    <PopoverContent
      aria-label={name}
      className={cn(
        SURFACE,
        "z-[60] max-h-[min(50dvh,20rem)] w-[min(21rem,calc(100vw-1.5rem))] space-y-2 overflow-y-auto p-2",
      )}
      material="solid"
      side="top"
    >
      {children}
    </PopoverContent>
  </Popover>
);

export const FooterSection = ({
  confirmSandboxExit,
  onChange,
  section,
}: {
  readonly confirmSandboxExit?: boolean;
  readonly onChange: (change: PickerChange) => void;
  readonly section: PickerSection;
}) => {
  const label = section.id === "permission" ? "Access" : section.label;
  return (
    <div aria-label={label} className="space-y-1" role="group">
      <p className={NOTE}>
        {label}
        {section.note === undefined ? "" : ` · ${section.note}`}
      </p>
      <div className="flex flex-wrap gap-1">
        {section.items.map((item) => {
          const change = { kind: section.id, value: item.value };
          const button = (
            <button
              aria-pressed={item.checked}
              className={cn(
                CONTROL,
                "min-h-8 border border-[oklch(var(--shell-divider))] px-2",
                item.checked && ACTIVE,
              )}
              disabled={item.disabled}
              key={item.value}
              onClick={() => {
                onChange(change);
              }}
              title={item.reason}
              type="button"
            >
              {item.label}
            </button>
          );
          return confirmSandboxExit === true &&
            sandboxExitOf(change, [section]) !== undefined ? (
            <AlertDialogTrigger asChild key={item.value}>
              {button}
            </AlertDialogTrigger>
          ) : (
            button
          );
        })}
      </div>
    </div>
  );
};
