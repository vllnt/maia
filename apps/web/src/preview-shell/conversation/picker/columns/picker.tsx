"use client";

import {
  type ComponentProps,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  buttonVariants,
  cn,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@vllnt/ui";

import { useCompact } from "../../../frame";
import { ShellLink } from "../../../navigation";
import { sectionHref } from "../../../settings";
import type { PickerColumn } from "../rules";
import { PickerChip, PickerReadout } from "../rules";
import {
  type Changeable,
  type PickerChange,
  type PickerChoice,
  type PickerItem,
  type PickerOffer,
  type PickerPhase,
  pickerSections,
  sandboxExitOf,
  summaryOf,
} from "../rules";

import { sectionOf } from "./columns";
import { FooterSection } from "./footer";
import { isComposingKey } from "./keys";
import { type PickerActions, PickerPanel } from "./panel";
import { CONTROL, SURFACE } from "./panel-columns";

export type SessionPickerProps = PickerActions & {
  /** The column the open picker stands at; absent while closed. */
  readonly at?: PickerColumn;
  /** Which of model and effort a started Session lets the person change. */
  readonly changeable?: Changeable;
  readonly choice: PickerChoice;
  /** Opens the picker at a column, or shuts it. */
  readonly onAt: (column?: PickerColumn) => void;
  readonly opener?: RefObject<HTMLElement | null>;
  /** What to offer; absent shows the selection as text with nothing to switch. */
  readonly options?: PickerOffer;
  readonly phase: PickerPhase;
};

const TITLE = "What this Session runs on";

export const StartProblem = ({ problem }: { readonly problem: string }) => (
  <p
    className="m-0 text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)] text-[oklch(var(--status-needs-you))]"
    role="status"
  >
    {`${problem}. Sending waits until it can start. `}
    <ShellLink
      className="underline underline-offset-2 hover:text-[oklch(var(--shell-text-primary))]"
      href={sectionHref("clis")}
    >
      Sign in
    </ShellLink>
  </p>
);

const KEEP = cn(buttonVariants(), CONTROL, "mt-0");

const LEAVE = cn(
  buttonVariants({ variant: "outline" }),
  CONTROL,
  "mt-2 border-[oklch(var(--status-failed))] text-[oklch(var(--status-failed))] sm:mt-0",
);

const SandboxExit = ({
  children,
  executor,
  item,
  onCancel,
  onConfirm,
}: {
  readonly children: ReactNode;
  readonly executor: string;
  readonly item?: PickerItem;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) => (
  <AlertDialog
    onOpenChange={(open) => {
      if (!open) onCancel();
    }}
    open={item !== undefined}
  >
    {children}
    <AlertDialogContent className={cn(SURFACE, "z-[70]")} data-material="solid">
      <AlertDialogHeader>
        <AlertDialogTitle>Leave the Maia sandbox?</AlertDialogTitle>
        <AlertDialogDescription>
          {`With ${item?.label ?? "this mode"}, ${executor} runs as you on this machine, outside the sandbox: it can read and change any file you can and run commands with your accounts. This applies to the new Session only, and the picker marks it until you send.`}
        </AlertDialogDescription>
      </AlertDialogHeader>
      {/* The safe choice leads: the filled button, last here so a phone's stacked footer puts it on top. */}
      <AlertDialogFooter>
        <AlertDialogAction className={LEAVE} onClick={onConfirm}>
          Run as me
        </AlertDialogAction>
        <AlertDialogCancel className={KEEP}>Keep the sandbox</AlertDialogCancel>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

const PickerLayer = ({
  chip,
  compact,
  content,
  layer,
  root,
  summary,
}: {
  readonly chip: RefObject<HTMLButtonElement | null>;
  readonly compact: boolean;
  readonly content: ReactNode;
  readonly layer: Pick<
    ComponentProps<typeof PopoverContent>,
    "finalFocus" | "material" | "onEscapeKeyDown" | "onOpenAutoFocus"
  >;
  readonly root: {
    readonly onOpenChange: (open: boolean) => void;
    readonly open: boolean;
  };
  readonly summary: ReturnType<typeof summaryOf>;
}) => {
  const Root = compact ? Sheet : Popover;
  const Trigger = compact ? SheetTrigger : PopoverTrigger;
  const Content = compact ? SheetContent : PopoverContent;
  const frame = compact
    ? "flex max-h-[calc(100dvh-3rem)] flex-col gap-0 rounded-none rounded-t-[var(--radius-surface)] border-[oklch(var(--shell-frame-border))]"
    : "max-h-[min(75dvh,32rem)] w-[min(26rem,calc(100vw-1.5rem))]";
  return (
    <Root {...root}>
      <Trigger asChild>
        <PickerChip ref={chip} summary={summary} />
      </Trigger>
      <Content
        {...layer}
        {...(compact
          ? { closeButton: false, side: "bottom" as const }
          : { align: "end" as const, side: "top" as const })}
        aria-label={TITLE}
        className={cn(SURFACE, "overflow-y-auto p-0", frame)}
      >
        {compact ? <SheetTitle className="sr-only">{TITLE}</SheetTitle> : null}
        {compact ? (
          <SheetDescription className="sr-only">
            Choose how and where the Session runs.
          </SheetDescription>
        ) : null}
        {compact ? (
          <>
            <div className="min-h-0 overflow-y-auto">{content}</div>
            <SheetClose
              className={cn(
                CONTROL,
                "mx-2 mb-2 min-h-8 border border-[oklch(var(--shell-divider))]",
              )}
            >
              Done
            </SheetClose>
          </>
        ) : (
          content
        )}
      </Content>
    </Root>
  );
};

const usePickerLayer = (
  { at, onAt, opener }: SessionPickerProps,
  confirming: boolean,
) => {
  const [query, setQuery] = useState("");
  const chip = useRef<HTMLButtonElement>(null);
  const handleClose = () => {
    setQuery("");
    onAt();
  };
  return {
    chip,
    handleClose,
    handleQuery: setQuery,
    layer: {
      finalFocus: () =>
        opener?.current?.isConnected === true ? opener.current : chip.current,
      material: "solid" as const,
      onEscapeKeyDown: (event: KeyboardEvent) => {
        if (confirming || isComposingKey(event)) event.preventDefault();
        else if (query !== "") {
          event.preventDefault();
          setQuery("");
        }
      },
      onOpenAutoFocus: (event: Event) => {
        event.preventDefault();
      },
    },
    query,
    root: {
      onOpenChange: (open: boolean) => {
        if (open) onAt("model");
        else handleClose();
      },
      open: at !== undefined,
    },
  };
};

/** A single picker in a popover or a sheet. The layer owns Escape and focus return. */
export const SessionPicker = (props: SessionPickerProps) => {
  const { at, choice, onChange, opener, options } = props;
  const compact = useCompact();
  const [held, setHeld] = useState<PickerChange>();
  const focus = usePickerLayer(props, held !== undefined);
  const summary = summaryOf(choice, options);
  if (options === undefined) return <PickerReadout summary={summary} />;
  const sections = pickerSections({ ...props, options });
  const access = sectionOf(sections, "permission");
  const exit = held === undefined ? undefined : sandboxExitOf(held, sections);
  const content =
    at === undefined ? null : (
      <PickerPanel
        {...props}
        accessConfirmation={
          access === undefined ? null : (
            <SandboxExit
              executor={summary.executor}
              {...(exit === undefined ? {} : { item: exit })}
              onCancel={() => {
                setHeld(undefined);
              }}
              onConfirm={() => {
                if (held !== undefined) onChange(held);
                setHeld(undefined);
              }}
            >
              <FooterSection
                confirmSandboxExit
                onChange={(change) => {
                  if (sandboxExitOf(change, sections) === undefined)
                    onChange(change);
                  else setHeld(change);
                }}
                section={access}
              />
            </SandboxExit>
          )
        }
        at={at}
        focusOnOpen={!compact || opener?.current != null}
        onClose={focus.handleClose}
        onQuery={focus.handleQuery}
        options={options}
        query={focus.query}
        sections={sections}
        summary={summary}
      />
    );
  return (
    <PickerLayer
      {...focus}
      compact={compact}
      content={content}
      summary={summary}
    />
  );
};
