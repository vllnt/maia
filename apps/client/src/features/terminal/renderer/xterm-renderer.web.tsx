import { type RefObject, useEffect, useRef } from "react";

import { Terminal as XtermTerminal } from "@xterm/xterm";
import { Effect } from "effect";

import { launchEffect } from "../../../platform/runtime";
import {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_ROWS,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_ROWS,
} from "../client";
import { terminalRendererPolicy } from "../limits/index.ts";

import { createTerminalOutputQueue } from "./output-queue";
import type { TerminalRendererProps } from "./renderer";
import { acquireTerminalXtermStyles } from "./xterm-styles";

type RendererResource = {
  readonly enqueue: (chunks: readonly Uint8Array[]) => boolean;
  readonly focus: () => void;
  readonly setInputEnabled: (enabled: boolean) => void;
};

type RendererHandle = {
  readonly dispose: () => void;
  readonly resource: RendererResource;
};

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, value));

function observeRendererSize(
  element: HTMLDivElement,
  terminal: XtermTerminal,
  onResize: TerminalRendererProps["onResize"],
) {
  let frame: number | undefined;
  let previousColumns = terminal.cols;
  let previousRows = terminal.rows;
  const fit = () => {
    frame = undefined;
    const bounds = element.getBoundingClientRect();
    const columns = clamp(
      Math.floor(bounds.width / (13 * 0.62)),
      MIN_TERMINAL_COLUMNS,
      MAX_TERMINAL_COLUMNS,
    );
    const rows = clamp(
      Math.floor(bounds.height / (13 * 1.25)),
      MIN_TERMINAL_ROWS,
      MAX_TERMINAL_ROWS,
    );
    if (columns === previousColumns && rows === previousRows) return;
    previousColumns = columns;
    previousRows = rows;
    terminal.resize(columns, rows);
    onResize({ columns, rows });
  };
  const observer = new ResizeObserver(() => {
    if (frame === undefined) frame = requestAnimationFrame(fit);
  });
  observer.observe(element);
  frame = requestAnimationFrame(fit);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    observer.disconnect();
  };
}

function acquireRenderer(
  element: HTMLDivElement,
  props: Omit<TerminalRendererProps, "inputEnabled" | "output" | "title">,
): RendererHandle {
  const terminal = new XtermTerminal({
    allowTransparency: false,
    convertEol: false,
    cursorBlink: true,
    cursorStyle: "block",
    disableStdin: true,
    fontFamily:
      "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontSize: 13,
    lineHeight: 1.25,
    macOptionIsMeta: true,
    screenReaderMode: true,
    scrollback: terminalRendererPolicy.maximumScrollbackLinesPerMountedTerminal,
    tabStopWidth: 8,
    theme: {
      background: props.colors.terminalBackground,
      cursor: props.colors.terminalForeground,
      foreground: props.colors.terminalForeground,
      selectionBackground: props.colors.terminalSelection,
    },
  });
  terminal.open(element);
  const releaseStyles = acquireTerminalXtermStyles();
  const input = terminal.onData(props.onData);
  const title = terminal.onTitleChange(props.onTitleChange);
  const stopObservingSize = observeRendererSize(
    element,
    terminal,
    (viewport) => {
      if (!terminal.options.disableStdin) props.onResize(viewport);
    },
  );
  const queue = createTerminalOutputQueue({
    write: (chunk, onWritten) => {
      terminal.write(chunk, onWritten);
    },
  });
  return {
    dispose: () => {
      queue.dispose();
      stopObservingSize();
      title.dispose();
      input.dispose();
      terminal.dispose();
      releaseStyles();
    },
    resource: {
      enqueue: queue.enqueue,
      focus: () => {
        terminal.focus();
      },
      setInputEnabled: (enabled) => {
        terminal.options.disableStdin = !enabled;
        if (enabled) {
          terminal.focus();
          props.onResize({ columns: terminal.cols, rows: terminal.rows });
        } else {
          terminal.blur();
        }
      },
    },
  };
}

function useTerminalFocusRequest(
  resource: RefObject<RendererResource | undefined>,
): void {
  useEffect(() => {
    const focus = () => {
      resource.current?.focus();
    };
    globalThis.addEventListener("maia:focus-active-terminal", focus);
    return () => {
      globalThis.removeEventListener("maia:focus-active-terminal", focus);
    };
  }, [resource]);
}

export function TerminalXtermRenderer(props: TerminalRendererProps) {
  const {
    colors,
    inputEnabled,
    onData,
    onResize,
    onTitleChange,
    output,
    title,
  } = props;
  const container = useRef<HTMLDivElement>(null);
  const inputEnabledRef = useRef(inputEnabled);
  const resource = useRef<RendererResource | undefined>(undefined);
  const lastOutputDeliveryId = useRef<number | undefined>(undefined);
  useTerminalFocusRequest(resource);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    lastOutputDeliveryId.current = undefined;
    const program = Effect.acquireUseRelease(
      Effect.sync(() => {
        const handle = acquireRenderer(element, {
          colors,
          onData,
          onResize,
          onTitleChange,
        });
        resource.current = handle.resource;
        handle.resource.setInputEnabled(inputEnabledRef.current);
        return handle;
      }),
      () => Effect.never,
      (handle) => Effect.sync(handle.dispose),
    );
    const interrupt = launchEffect(program, {
      onExit: () => {
        resource.current = undefined;
        lastOutputDeliveryId.current = undefined;
      },
    });
    return interrupt;
  }, [colors, onData, onResize, onTitleChange]);

  useEffect(() => {
    inputEnabledRef.current = inputEnabled;
    resource.current?.setInputEnabled(inputEnabled);
  }, [inputEnabled]);

  useEffect(() => {
    if (
      output === undefined ||
      output.deliveryId === lastOutputDeliveryId.current
    )
      return;
    const accepted = resource.current?.enqueue(output.bytes) ?? false;
    if (accepted) {
      lastOutputDeliveryId.current = output.deliveryId;
      output.accept();
    } else {
      output.reject();
    }
  }, [output]);

  return (
    <div
      aria-label={`Terminal renderer for ${title}`}
      data-maia-xterm-structural-v1=""
      ref={container}
      role="application"
      style={{ height: "100%", minHeight: 0, minWidth: 0, width: "100%" }}
    />
  );
}
