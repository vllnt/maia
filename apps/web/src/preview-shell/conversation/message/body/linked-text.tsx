import { MentionChip } from "../../../mentions";
import type { MentionSource } from "../../multiplayer";

import { type LinkSource, tokensOf } from "./tokens";

/** Where a message's links go: mentions and Sessions from the source, files the Node listed, and the file opener. */
export type LinkContext = {
  /** The file paths the Node listed for this conversation (a Session's changed files). */
  readonly files?: readonly string[];
  readonly mentions?: MentionSource;
  /** Opens a listed file in the right panel; absent leaves file paths as text. */
  readonly onOpenFile?: (path: string, line?: number) => void;
};

const NO_FILES: readonly string[] = [];

const LINK =
  "rounded-[var(--radius-control)] underline decoration-[oklch(var(--shell-text-muted))] underline-offset-2 hover:decoration-[oklch(var(--shell-text-primary))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[oklch(var(--status-unread))]";

const sourceOf = ({
  files,
  mentions,
  onOpenFile,
}: LinkContext): LinkSource => ({
  candidates: mentions?.candidates ?? [],
  files: onOpenFile === undefined ? NO_FILES : (files ?? NO_FILES),
});

const fileLabel = (path: string, line?: number) =>
  line === undefined
    ? `Open ${path} in the right panel`
    : `Open ${path} at line ${String(line)} in the right panel`;

/**
 * A run of prose with its links: mentions and known Session ids as chips,
 * URLs as links that open a new tab, and the files the Node listed as buttons
 * that open the right panel. Anything the Node did not return stays text.
 */
export const LinkedText = ({
  context,
  text,
}: {
  readonly context: LinkContext;
  readonly text: string;
}) => {
  const { mentions, onOpenFile } = context;
  return tokensOf(text, sourceOf(context)).map((token) => {
    switch (token.kind) {
      case "text":
        return <span key={token.at}>{token.text}</span>;
      case "url":
        return (
          <a
            className={LINK}
            href={token.href}
            key={token.at}
            rel="noopener noreferrer"
            target="_blank"
          >
            {token.text}
          </a>
        );
      case "mention":
        return mentions === undefined ? (
          <span key={token.at}>{token.text}</span>
        ) : (
          <MentionChip
            key={token.at}
            target={token.target}
            viewer={mentions.viewer}
          />
        );
      case "file":
        return (
          <button
            aria-label={fileLabel(token.path, token.line)}
            className={`${LINK} inline cursor-pointer border-0 bg-transparent p-0 font-[inherit] text-[length:inherit] text-[oklch(var(--shell-text-primary))]`}
            key={token.at}
            onClick={() => {
              onOpenFile?.(token.path, token.line);
            }}
            title={fileLabel(token.path, token.line)}
            type="button"
          >
            {token.text}
          </button>
        );
    }
  });
};
