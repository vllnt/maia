"use client";

import {
  createContext,
  type PointerEvent,
  type ReactNode,
  use,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn, Sheet, SheetContent, SheetTitle } from "@vllnt/ui";

/** How far a swipe toward the drawer's edge travels before it closes the drawer. */
export const SWIPE_CLOSE_PX = 60;

/**
 * Whether a finished swipe closes a drawer: it went toward the drawer's own
 * edge by `SWIPE_CLOSE_PX` and more sideways than up or down.
 */
export const swipeCloses = (side: "left" | "right", dx: number, dy: number) => {
  const toward = side === "left" ? -dx : dx;
  return toward >= SWIPE_CLOSE_PX && Math.abs(dx) > Math.abs(dy);
};

/** The open drawer's place for the shell's toast, and how a drawer sets it. */
type ToastSlot = {
  readonly node: HTMLElement | null;
  readonly set: (node: HTMLElement | null) => void;
};

const ToastSlotContext = createContext<ToastSlot | undefined>(undefined);

/** Holds the place an open drawer gives the shell's toast. */
export const ToastSlotProvider = ({
  children,
}: {
  readonly children: ReactNode;
}) => {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const value = useMemo(() => ({ node, set: setNode }), [node]);
  return <ToastSlotContext value={value}>{children}</ToastSlotContext>;
};

/**
 * Where the shell's toast renders while a drawer is open: inside the
 * drawer, the one layer a modal sheet lets a press reach. None while no
 * drawer shows.
 */
export const useToastSlot = (): HTMLElement | null =>
  use(ToastSlotContext)?.node ?? null;

/**
 * A side drawer below the breakpoint where its pane sits in the row. The
 * library's sheet moves focus in, traps it and gives it back on close; Esc,
 * the backdrop and a swipe toward the edge close it. It holds the shell's
 * toast while open.
 */
export const FrameDrawer = ({
  children,
  id,
  label,
  onOpenChange,
  open,
  side,
}: {
  readonly children: ReactNode;
  readonly id: string;
  readonly label: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly open: boolean;
  readonly side: "left" | "right";
}) => {
  const start = useRef<{ x: number; y: number }>(undefined);
  const setSlot = use(ToastSlotContext)?.set;
  const handleSlot = useCallback(
    (node: HTMLDivElement | null) => {
      if (setSlot === undefined || node === null) return;
      setSlot(node);
      return () => {
        setSlot(null);
      };
    },
    [setSlot],
  );
  const handleDown = (event: PointerEvent) => {
    start.current = { x: event.clientX, y: event.clientY };
  };
  const handleUp = (event: PointerEvent) => {
    const from = start.current;
    start.current = undefined;
    if (
      from !== undefined &&
      swipeCloses(side, event.clientX - from.x, event.clientY - from.y)
    )
      onOpenChange(false);
  };
  return (
    <Sheet onOpenChange={onOpenChange} open={open}>
      <SheetContent
        aria-describedby={undefined}
        className={cn(
          // A drawer portals out of the frame, so it pads below a phone's status bar itself; the inset is 0 elsewhere.
          "gap-0 border-[oklch(var(--shell-frame-border))] p-0 pt-[env(safe-area-inset-top)] [&>button.absolute]:hidden",
          // The right panel is a full-width sheet on a phone, so its Home and Settings tabs both fit; there its edge is the window's, with no line.
          side === "left"
            ? "w-[min(20rem,86vw)] bg-[oklch(var(--shell-rail-bg))]"
            : "w-[min(28rem,100vw)] bg-[oklch(var(--shell-canvas))] max-[448px]:border-l-0 sm:max-w-md",
        )}
        id={id}
        onPointerDown={handleDown}
        onPointerUp={handleUp}
        side={side}
      >
        <SheetTitle className="sr-only">{label}</SheetTitle>
        {children}
        <div ref={handleSlot} />
      </SheetContent>
    </Sheet>
  );
};
