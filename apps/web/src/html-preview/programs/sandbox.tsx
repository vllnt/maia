"use client";

import { type ReactNode, useEffect, useReducer, useRef, useState } from "react";

import { Effect, Fiber } from "effect";

import { browserPreviewPage } from "../protocol";
import { FRAME_PATH, FRAME_SANDBOX } from "../protocol";
import { HEIGHT } from "../protocol";
import { frameReducer, LOADING } from "../protocol";

import { followFrame } from "./programs";

type FrameProps = {
  /** Fills the box around it instead of following the document's height. */
  readonly fill?: boolean;
  readonly html: string;
  /** What takes the frame's place once its page left the preview. */
  readonly left: ReactNode;
  /** `false` puts the page in a frame that runs no script; it then reports no height and keeps the first one. */
  readonly scripts?: false;
  /** What a host that runs no frame shows in its place. */
  readonly unavailable: ReactNode;
};

/**
 * The box a person may drag taller or shorter. Until they do, the box takes
 * the height of the frame inside it; once dragged, the browser's own height
 * wins and the frame fills it. Full screen takes the whole of its region.
 */
const BOX =
  "min-h-16 resize-y overflow-hidden group-data-[fullscreen=true]/html-preview:!h-full group-data-[fullscreen=true]/html-preview:resize-none";

/** A page's canvas is white until the page says otherwise, in either theme. */
const FRAME = "block w-full border-0 bg-white";

/**
 * One load of the frame: its state lasts as long as its HTML does. A frame
 * whose page left goes out of the page, and with it whatever took its place.
 */
const LoadedFrame = ({
  fill = false,
  html,
  left,
  scripts,
  unavailable,
}: FrameProps) => {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, dispatch] = useReducer(frameReducer, LOADING);
  useEffect(() => {
    const element = frame.current;
    if (element === null) return;
    const fiber = Effect.runFork(
      followFrame(
        element,
        scripts === false ? { html, scripts } : { html },
        dispatch,
      ).pipe(Effect.provide(browserPreviewPage)),
    );
    return () => {
      Effect.runFork(Fiber.interrupt(fiber));
    };
  }, [html, scripts]);
  if (state.kind === "left") return left;
  const off = state.kind === "unavailable";
  const height =
    state.kind === "live" ? (state.height ?? HEIGHT.initial) : HEIGHT.initial;
  return (
    <>
      {off ? unavailable : null}
      <div className={fill ? "h-full" : BOX} hidden={off}>
        <iframe
          className={`${FRAME} ${fill ? "h-full" : "max-h-full min-h-full"}`}
          onLoad={() => {
            dispatch({ kind: "loaded" });
          }}
          ref={frame}
          referrerPolicy="no-referrer"
          sandbox={FRAME_SANDBOX}
          src={FRAME_PATH}
          style={fill ? undefined : { height }}
          title="HTML preview"
        />
      </div>
    </>
  );
};

/**
 * Untrusted HTML, running: the app's static frame document in a frame that
 * may run scripts and nothing else, given the HTML by message. The frame
 * never has the app's origin, so it reads no cookie, no storage, no token
 * and nothing of this page. The frame document keeps the page in a frame of
 * its own, under a policy that lets the page load nothing remote and lets
 * its frame go to no address; a page that tries has `left`, and the frame
 * gives way to `left`. New HTML loads the frame again, since a frame takes
 * its HTML once.
 */
export const SandboxedFrame = (props: FrameProps) => {
  const [shown, setShown] = useState({ html: props.html, load: 0 });
  if (shown.html !== props.html)
    setShown({ html: props.html, load: shown.load + 1 });
  return <LoadedFrame {...props} html={shown.html} key={shown.load} />;
};
