"use client";

import { useEffect, useRef, useState } from "react";

import {
  AIArtifact,
  AIArtifactContent,
  AIArtifactCopyButton,
  AIArtifactFullscreenButton,
  AIArtifactToolbar,
  Button,
  CodeBlock,
  SegmentedControl,
  SegmentedControlItem,
  useAIArtifact,
} from "@vllnt/ui";
import { Effect, Fiber } from "effect";
import { ExternalLink } from "lucide-react";

import { browserPreviewPage } from "./page";
import { openInWindow } from "./programs";
import { SandboxedFrame } from "./sandbox";
import {
  choiceFor,
  isPreviewView,
  PREVIEW_VIEWS,
  type PreviewChoice,
  type PreviewView,
} from "./views";

const LABELS = {
  content: "Preview content",
  copied: "Copied",
  copy: "Copy HTML",
  enterFullscreen: "Full screen",
  exitFullscreen: "Exit full screen",
};

/** In the transcript a card of the message's width; full screen, the whole window inside the safe areas. */
const CARD =
  "group/html-preview my-0 max-w-full gap-2 rounded-lg p-2 data-[fullscreen=true]:fixed data-[fullscreen=true]:inset-0 data-[fullscreen=true]:z-50 data-[fullscreen=true]:rounded-none data-[fullscreen=true]:border-0 data-[fullscreen=true]:pb-[max(0.5rem,env(safe-area-inset-bottom))] data-[fullscreen=true]:pl-[max(0.5rem,env(safe-area-inset-left))] data-[fullscreen=true]:pr-[max(0.5rem,env(safe-area-inset-right))] data-[fullscreen=true]:pt-[max(0.5rem,env(safe-area-inset-top))]";

const CONTENT = "min-h-0 p-0 group-data-[fullscreen=true]/html-preview:flex-1";

const NOTE =
  "m-0 text-[length:var(--shell-fs-meta)] leading-[var(--shell-lh-meta)] text-[oklch(var(--shell-text-muted))]";

const Source = ({ html }: { readonly html: string }) => (
  <CodeBlock className="my-0 max-w-full border-0" language="html">
    {html}
  </CodeBlock>
);

/** The source in the frame's place, under a line that says why. */
const SourceWithNote = ({
  html,
  note,
}: {
  readonly html: string;
  readonly note: string;
}) => (
  <div className="flex flex-col gap-2 p-2">
    <p className={NOTE} role="status">
      {note}
    </p>
    <Source html={html} />
  </div>
);

/**
 * Opens the preview in tabs of its own. Each tab keeps asking this page for
 * the HTML (once per load) until the preview leaves the page. A hand-off
 * that ends on its own (the host opened no tab) drops out of the list.
 */
const useOpenWindow = (html: string) => {
  const [refused, setRefused] = useState(false);
  const fibers = useRef(new Set<Fiber.Fiber<void>>());
  useEffect(() => {
    const running = fibers.current;
    return () => {
      running.forEach((fiber) => Effect.runFork(Fiber.interrupt(fiber)));
    };
  }, []);
  const open = () => {
    setRefused(false);
    const running = fibers.current;
    const fiber = Effect.runFork(
      openInWindow(html, () => {
        setRefused(true);
      }).pipe(Effect.provide(browserPreviewPage)),
    );
    running.add(fiber);
    fiber.addObserver(() => {
      running.delete(fiber);
    });
  };
  return { open, refused };
};

/** The preview's controls: which face shows, copy, a tab of its own and full screen (Escape leaves it). */
const Toolbar = ({
  onOpen,
  onView,
  view,
}: {
  readonly onOpen: () => void;
  readonly onView: (view: PreviewView) => void;
  readonly view: PreviewView;
}) => {
  const { fullscreen, toggleFullscreen } = useAIArtifact();
  return (
    <AIArtifactToolbar
      aria-label="HTML preview controls"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !fullscreen) return;
        event.stopPropagation();
        toggleFullscreen();
      }}
    >
      <SegmentedControl
        aria-label="Preview view"
        onValueChange={(value) => {
          if (isPreviewView(value)) onView(value);
        }}
        size="sm"
        value={view}
      >
        {PREVIEW_VIEWS.map(({ label, view: value }) => (
          <SegmentedControlItem key={value} value={value}>
            {label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <span className="flex-1" />
      <AIArtifactCopyButton />
      <Button
        aria-label="Open in a new tab"
        className="size-8"
        onClick={onOpen}
        size="icon"
        type="button"
        variant="ghost"
      >
        <ExternalLink aria-hidden="true" className="size-4" />
      </Button>
      <AIArtifactFullscreenButton />
    </AIArtifactToolbar>
  );
};

/**
 * A block of HTML, shown first as its source. The toggle runs it as the
 * page it makes, in a sandboxed frame (`SandboxedFrame`), and switching back
 * stops the page. Nothing runs before a person asks (D-442): the frame's
 * policy does not hold WebRTC. A host that runs no frame shows the source
 * and says so, and so does a page that tried to leave the preview.
 */
export const HtmlPreview = ({ html }: { readonly html: string }) => {
  const [storedChoice, setStoredChoice] = useState<PreviewChoice>({
    html,
    view: "source",
  });
  // A new page drops the stored choice at once, so the old HTML coming back
  // later starts on its source too.
  const choice = choiceFor(storedChoice, html);
  if (choice !== storedChoice) setStoredChoice(choice);
  const { view } = choice;
  const setView = (next: PreviewView) => {
    setStoredChoice({ html, view: next });
  };
  const { open, refused } = useOpenWindow(html);
  return (
    <AIArtifact
      aria-label="HTML preview"
      className={CARD}
      labels={LABELS}
      type="html"
      value={html}
    >
      <Toolbar onOpen={open} onView={setView} view={view} />
      <AIArtifactContent className={CONTENT}>
        {view === "rendered" ? (
          <SandboxedFrame
            html={html}
            left={
              <SourceWithNote
                html={html}
                note="This page tried to leave the preview, so it was stopped. This is its source."
              />
            }
            unavailable={
              <SourceWithNote
                html={html}
                note="Live preview is not offered here. This is the source of the page."
              />
            }
          />
        ) : (
          <Source html={html} />
        )}
      </AIArtifactContent>
      {refused ? (
        <p className={NOTE} role="status">
          A new tab could not be opened here.
        </p>
      ) : null}
    </AIArtifact>
  );
};
