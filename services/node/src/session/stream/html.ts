import { createHash } from "node:crypto";

import {
  MAX_SESSION_HTML_FILE_BYTES,
  MAX_SESSION_ITEM_HTML_BYTES,
} from "@maiaos/protocol";
import { Effect, Option, Queue, type Scope, Semaphore } from "effect";

import type { SessionItemSink } from "./state.js";

/** Pages the reader has not reached yet; a write past it waits for the page's next write. */
const MAX_PENDING_PAGES = 32;
/** Pages whose last digest the Session remembers, so an unchanged page stays quiet. */
const MAX_FOLLOWED_PAGES = 256;
const PAGE_NAME = /\.html?$/iu;

type PageFile = { readonly bytes: Uint8Array; readonly path: string };

/**
 * Reads a regular file of at most `maximumBytes` below `root`, by a path a
 * harness named, and answers the bytes with the path below `root`. It answers
 * none for a path that leaves the folder or crosses a link, and for a file
 * that is missing or larger.
 */
export type SessionFileReader = (
  root: string,
  path: string,
  maximumBytes: number,
) => Effect.Effect<Option.Option<PageFile>>;

/** Where a Session's pages live and how the Node reads one: the stream opens no file by itself. */
export type HtmlPageSource = {
  readonly readFile: SessionFileReader;
  /** The Session's working directory. */
  readonly worktree: string;
};

/** The part of a Session's writer the pages go through. */
type ItemIngest = { readonly items: SessionItemSink };

type Follower = HtmlPageSource & {
  readonly digests: Map<string, string>;
  readonly ingest: ItemIngest;
  readonly pending: Set<string>;
  reported: number;
};

/**
 * The text of a page of valid UTF-8 within the item bound; a larger page, or
 * one in another encoding, travels as its file reference alone.
 */
const pageText = (bytes: Uint8Array): { readonly html?: string } => {
  if (bytes.byteLength > MAX_SESSION_ITEM_HTML_BYTES) return {};
  const content = Buffer.from(bytes);
  const html = content.toString("utf8");
  return Buffer.from(html, "utf8").equals(content) ? { html } : {};
};

const remember = (follower: Follower, path: string, digest: string): void => {
  follower.digests.delete(path);
  const oldest: string | undefined = follower.digests.keys().next().value;
  if (follower.digests.size >= MAX_FOLLOWED_PAGES && oldest !== undefined)
    follower.digests.delete(oldest);
  follower.digests.set(path, digest);
};

/** One part a page version: a rewrite with the same bytes reports nothing. */
const reportPage = (follower: Follower, file: PageFile): void => {
  const digest = `sha256:${createHash("sha256").update(file.bytes).digest("hex")}`;
  if (follower.digests.get(file.path) === digest) return;
  remember(follower, file.path, digest);
  follower.reported += 1;
  follower.ingest.items.itemCompleted({
    item: {
      file: { byteLength: file.bytes.byteLength, digest, path: file.path },
      ...pageText(file.bytes),
      kind: "html",
    },
    key: `html_page_${String(follower.reported)}`,
    status: "completed",
  });
};

const readPending = (follower: Follower): Effect.Effect<void> =>
  Effect.suspend(() => {
    const paths = [...follower.pending];
    follower.pending.clear();
    return Effect.forEach(
      paths,
      (path) =>
        follower
          .readFile(follower.worktree, path, MAX_SESSION_HTML_FILE_BYTES)
          .pipe(
            Effect.map(
              Option.map((file) => {
                reportPage(follower, file);
              }),
            ),
          ),
      { discard: true },
    );
  });

type Completed = Parameters<SessionItemSink["itemCompleted"]>[0];

/** The pages a completed file change wrote; a deleted page has no version to show. */
const writtenPages = (input: Completed): readonly string[] =>
  input.status === "completed" && input.item.kind === "file_change"
    ? input.item.changes
        .filter(
          (change) => change.change !== "delete" && PAGE_NAME.test(change.path),
        )
        .map((change) => change.path)
    : [];

const notePages = (follower: Follower, input: Completed): boolean => {
  const pages = writtenPages(input).slice(
    0,
    Math.max(0, MAX_PENDING_PAGES - follower.pending.size),
  );
  pages.forEach((path) => follower.pending.add(path));
  return pages.length > 0;
};

const newFollower = (ingest: ItemIngest, source: HtmlPageSource): Follower => ({
  ...source,
  digests: new Map(),
  ingest,
  pending: new Set(),
  reported: 0,
});

/**
 * Follows the HTML pages an agent writes in its Session's working directory.
 * After each completed file change that adds or updates an `.html` or `.htm`
 * file there, the ingest reports an `html` item with the file's path, size
 * and digest, and its text when it fits the item. A rewrite reports a new
 * item with a new digest, which is what a viewer reloads on.
 *
 * The file change a harness reports is the one signal: the Node watches no
 * folder, so the stream misses a page a shell command writes. The change
 * names the page below the working directory as the Node knows it; the same
 * folder under another name is not matched. `settled` ends once every page
 * noted so far is in the stream.
 */
export const followHtmlPages = <TIngest extends ItemIngest>(
  ingest: TIngest,
  source: HtmlPageSource,
): Effect.Effect<
  TIngest & { readonly settled: Effect.Effect<void> },
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const follower = newFollower(ingest, source);
    const wake = yield* Queue.dropping<true>(1);
    const reader = yield* Semaphore.make(1);
    const settled = reader.withPermits(1)(readPending(follower));
    yield* Effect.forkScoped(
      Effect.forever(Queue.take(wake).pipe(Effect.andThen(settled))),
    );
    return {
      ...ingest,
      items: {
        ...ingest.items,
        itemCompleted: (input) => {
          ingest.items.itemCompleted(input);
          if (notePages(follower, input)) Queue.offerUnsafe(wake, true);
        },
      },
      settled,
    };
  });
