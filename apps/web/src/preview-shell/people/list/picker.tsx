"use client";

import { type ReactElement, useState } from "react";

import {
  Drawer,
  DrawerContent,
  DrawerTitle,
  DrawerTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@vllnt/ui";

import { useCompact } from "../../frame";

import { PrincipalList, type PrincipalListProps } from "./list";

export type PrincipalPickerProps = Omit<PrincipalListProps, "onClose"> & {
  /** The button that opens the picker; it becomes the trigger as is. */
  readonly children: ReactElement;
  readonly onOpenChange?: (open: boolean) => void;
  /** Controlled open state; absent lets the picker own it. */
  readonly open?: boolean;
};

/**
 * One picker for People, Agents and Teams (owner, 25 Nov): assign, mention,
 * reviewer and share all use it. A popover on a wide window, a bottom drawer
 * on a phone. The drawer drops the library's top margin: its panel sits at
 * the window's bottom by its own offset, and the margin pushed its last rows
 * below the window. Fixture data until the Node has person principals (R-MP1).
 */
export const PrincipalPicker = ({
  children,
  onOpenChange,
  open,
  ...list
}: PrincipalPickerProps) => {
  const compact = useCompact();
  const [own, setOwn] = useState(false);
  const isOpen = open ?? own;
  const setOpen = (next: boolean) => {
    setOwn(next);
    onOpenChange?.(next);
  };
  const close = () => {
    setOpen(false);
  };
  if (compact)
    return (
      <Drawer onOpenChange={setOpen} open={isOpen}>
        <DrawerTrigger asChild>{children}</DrawerTrigger>
        <DrawerContent className="mt-0 flex max-h-[85vh] flex-col bg-[oklch(var(--shell-canvas))]">
          <DrawerTitle className="px-4 pb-2 pt-1 text-[length:var(--shell-fs-body)] font-[var(--shell-fw-semibold)]">
            {list.label}
          </DrawerTitle>
          <PrincipalList {...list} onClose={close} />
        </DrawerContent>
      </Drawer>
    );
  return (
    <Popover onOpenChange={setOpen} open={isOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex max-h-[min(26rem,var(--radix-popover-content-available-height))] w-72 flex-col overflow-hidden rounded-[var(--radius-surface)] border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] p-0"
      >
        <PrincipalList {...list} onClose={close} />
      </PopoverContent>
    </Popover>
  );
};
