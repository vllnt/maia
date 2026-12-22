import { cell } from "../../command-line/index.js";

/** Terminal columns of a string: callers pass pi-tui's `visibleWidth`, so views import no terminal library. */
export type Width = (text: string) => number;

/** Text and the SGR parameters that color it. */
export type Span = readonly [text: string, style?: string];

export type Draw = {
  /** Node text through `cell()`, cut between characters and ended by `~` when wider than `size`. */
  readonly clip: (text: string, size: number) => string;
  /** `text` clipped, then padded to `size` columns, the last one a gap. */
  readonly column: (text: string, size: number) => string;
  readonly columns: number;
  /** One output line, never wider than the terminal. */
  readonly line: (spans: readonly Span[]) => string;
  readonly width: Width;
};

const paint = ([text, style]: Span): string =>
  style === undefined ? text : `\u001B[${style}m${text}\u001B[0m`;

const clipWith =
  (width: Width) =>
  (value: string, size: number): string => {
    const text = cell(value);
    if (width(text) <= size) return text;
    const parts = Array.from(
      new Intl.Segmenter().segment(text),
      (part) => part.segment,
    );
    const kept = parts.findIndex(
      (_, index) => width(`${parts.slice(0, index + 1).join("")}~`) > size,
    );
    return size < 1 ? "" : `${parts.slice(0, Math.max(kept, 0)).join("")}~`;
  };

export const makeDraw = (options: {
  readonly color: boolean;
  readonly columns: number;
  readonly width: Width;
}): Draw => {
  const { color, columns, width } = options;
  const clip = clipWith(width);
  return {
    clip,
    column: (text, size) => {
      const shown = clip(text, size - 1);
      return `${shown}${" ".repeat(Math.max(0, size - width(shown)))}`;
    },
    columns,
    line: (spans) => {
      const plain = spans.map(([text]) => text).join("");
      if (width(plain) > columns) return clip(plain, columns);
      return color ? spans.map(paint).join("") : plain;
    },
    width,
  };
};
