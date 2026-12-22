"use client";

import { useEffect, useEffectEvent, useRef } from "react";

import { cn } from "@vllnt/ui";
import { X } from "lucide-react";

import { cssOf, describeChange, type Draft } from "../document";
import { CustomizePanel } from "../use-customize";
import { useCustomize } from "../use-customize";

import { useDismiss } from "./use-dismiss";

const TEXT = "text-[length:var(--shell-fs-row)] leading-[var(--shell-lh-row)]";
const FOCUS =
  "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--shell-text-secondary))]";
const BUTTON = cn(
  "inline-flex h-8 shrink-0 items-center justify-center rounded-[var(--shell-rail-row-radius)] border border-[oklch(var(--shell-composer-border))] px-3 text-[oklch(var(--shell-text-primary))] hover:bg-[oklch(var(--shell-row-hover))]",
  TEXT,
  FOCUS,
);
const BUTTON_ON =
  "border-[oklch(var(--shell-text-primary))] bg-[oklch(var(--shell-text-primary))] text-[oklch(var(--shell-canvas))] hover:bg-[oklch(var(--shell-text-primary))]";
const CARD =
  "border border-[oklch(var(--shell-frame-border))] bg-[oklch(var(--shell-canvas))] text-[oklch(var(--shell-text-primary))] shadow-[0_8px_30px_rgb(0_0_0/0.25)]";

/** What the preview changes, in a line: the request when a person asked, else the changes. */
const lineOf = ({ changes, request }: Draft): string => {
  if (request !== undefined) return `"${request}"`;
  const [first, ...rest] = changes.map(describeChange);
  return rest.length === 0 || first === undefined
    ? (first ?? "")
    : `${first} and ${String(rest.length)} more`;
};

/**
 * The bar a preview shows under: what changed, Keep and Discard. Keep here is
 * the one way a change saves, and the bar reads the same whoever proposed the
 * change, a control or a model.
 */
const PreviewBar = ({
  draft,
  onDiscard,
  onKeep,
}: {
  readonly draft: Draft;
  readonly onDiscard: () => void;
  readonly onKeep: () => void;
}) => (
  <div
    aria-label="Preview of your changes"
    className={cn(
      "fixed inset-x-2 bottom-2 z-[70] mx-auto flex max-w-xl flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--shell-rail-row-radius)] px-3 py-2 font-[family-name:var(--shell-font-sans)]",
      CARD,
    )}
    data-customize-preview=""
    data-customize-surface=""
    role="status"
  >
    <p className={cn(TEXT, "min-w-0 flex-1")}>
      <span className="font-[var(--shell-fw-semibold)]">Preview</span>
      <span className="ml-2 text-[oklch(var(--shell-text-secondary))]">
        {lineOf(draft)}
      </span>
    </p>
    <span className="flex gap-x-2">
      <button
        className={BUTTON}
        onClick={onDiscard}
        title="Discard the preview"
        type="button"
      >
        Discard
      </button>
      <button className={cn(BUTTON, BUTTON_ON)} onClick={onKeep} type="button">
        Keep
      </button>
    </span>
  </div>
);

/**
 * The Customise panel over the page, not a dialog: the shell stays in view
 * and in use behind it, because the point is to watch it change. Its button
 * closes it and leaves a preview on its bar; Escape cancels: it drops the
 * preview and closes. Both give the focus back to where a person was.
 */
const FloatingPanel = ({
  onCancel,
  onClose,
}: {
  /** Escape: drop the preview and close. */
  readonly onCancel: () => void;
  readonly onClose: () => void;
}) => {
  const giveBack = useDismiss(onCancel);
  return (
    <aside
      aria-label="Customise"
      className={cn(
        "fixed inset-x-2 bottom-16 z-[60] flex max-h-[min(70dvh,44rem)] flex-col rounded-[var(--shell-rail-row-radius)] md:inset-x-auto md:bottom-auto md:right-3 md:top-14 md:w-[26rem]",
        CARD,
      )}
      data-customize-surface=""
    >
      <header className="flex items-center gap-x-2 border-b border-[oklch(var(--shell-divider))] py-2 pl-4 pr-2">
        <h2
          className={cn(
            TEXT,
            "min-w-0 flex-1 font-[family-name:var(--shell-font-sans)] font-[var(--shell-fw-semibold)]",
          )}
        >
          Customise
        </h2>
        <button
          aria-label="Close Customise"
          className={cn(BUTTON, "w-8 px-0")}
          onClick={() => {
            giveBack();
            onClose();
          }}
          title="Close (Esc also drops a preview)"
          type="button"
        >
          <X aria-hidden="true" className="size-3.5" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <CustomizePanel />
      </div>
    </aside>
  );
};

/**
 * A person's customisation applied to the frame, mounted once: the theme's
 * variables as a style sheet built from the app's own tables, the rail's
 * width handed to the frame's pane, the preview bar while a draft shows and
 * the Customise panel when the launcher opened it.
 */
export const CustomizeHost = ({
  onRailWidth,
}: {
  /**
   * Sizes the rail's pane; absent where the frame has no resizable rail.
   * `first` is the saved width at load (the server render and the
   * hydration pass hold no store and wait), `saved` a saved change,
   * `preview` a width shown while a preview lasts (`undefined` ends it).
   */
  readonly onRailWidth?: (
    px: number | undefined,
    from: "first" | "preview" | "saved",
  ) => void;
}) => {
  const { config, state, store } = useCustomize();
  const css = cssOf(config);
  const saved = state.saved.config.layout.rail.width;
  const shown = config.layout.rail.width;
  const previewed = shown === saved ? undefined : shown;
  const loaded = useRef(false);
  const resize = useEffectEvent(
    (px: number | undefined, from: "first" | "preview" | "saved") => {
      onRailWidth?.(px, from);
    },
  );
  useEffect(() => {
    if (store === undefined) return;
    const from = loaded.current ? "saved" : "first";
    loaded.current = true;
    if (saved !== undefined || from === "saved") resize(saved, from);
  }, [saved, store]);
  const previewing = useRef(false);
  useEffect(() => {
    if (previewed === undefined && !previewing.current) return;
    previewing.current = previewed !== undefined;
    resize(previewed, "preview");
  }, [previewed]);
  return (
    <>
      {css === "" ? null : <style data-customize-theme="">{css}</style>}
      {state.open && store !== undefined ? (
        <FloatingPanel
          onCancel={() => {
            store.discard();
            store.setOpen(false);
          }}
          onClose={() => {
            store.setOpen(false);
          }}
        />
      ) : null}
      {state.draft === undefined || store === undefined ? null : (
        <PreviewBar
          draft={state.draft}
          onDiscard={() => {
            store.discard();
          }}
          onKeep={() => {
            store.keep();
          }}
        />
      )}
    </>
  );
};
