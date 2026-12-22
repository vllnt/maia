"use client";

import { useEffect, useState } from "react";

import { Effect, Fiber, Option } from "effect";

import { browserPreviewPage } from "../protocol";

import { requestHtml } from "./programs";
import { SandboxedFrame } from "./sandbox";

type Shown =
  | { readonly html: string; readonly kind: "page" }
  | { readonly kind: "nothing" }
  | { readonly kind: "waiting" };

const WAITING: Shown = { kind: "waiting" };

const NOTE = "m-auto max-w-prose p-6 text-center text-sm text-muted-foreground";

/**
 * A preview in a tab of its own: the same sandboxed frame, filling the tab.
 * This page is the app's and holds the frame and nothing else; it asks the page that
 * opened it for the HTML, so the HTML never sits in an address, and the
 * page the HTML makes still runs without the app's origin.
 */
export const HtmlPreviewWindow = () => {
  const [shown, setShown] = useState<Shown>(WAITING);
  useEffect(() => {
    const fiber = Effect.runFork(
      requestHtml.pipe(
        Effect.provide(browserPreviewPage),
        Effect.tap((answer) =>
          Effect.sync(() => {
            setShown(
              Option.match(answer, {
                onNone: (): Shown => ({ kind: "nothing" }),
                onSome: (html): Shown => ({ html, kind: "page" }),
              }),
            );
          }),
        ),
      ),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, []);
  return (
    <main className="flex h-dvh flex-col bg-background text-foreground">
      {shown.kind === "page" ? (
        <SandboxedFrame
          fill
          html={shown.html}
          left={
            <p className={NOTE} role="status">
              This page tried to leave the preview, so it was stopped.
            </p>
          }
          unavailable={
            <p className={NOTE} role="status">
              Live preview is not offered here.
            </p>
          }
        />
      ) : (
        <p className={NOTE} role="status">
          {shown.kind === "waiting"
            ? "Opening the preview…"
            : "Nothing to preview. Open a preview from a Session."}
        </p>
      )}
    </main>
  );
};
