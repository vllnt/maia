import { basename, join } from "node:path";

import type { ProjectDiscoverResult } from "@maiaos/protocol";
import { Effect, FileSystem, Option } from "effect";

import { parseRemoteUrl } from "../../session/worktree/checkout/index.js";

export type DiscoveredRepository =
  ProjectDiscoverResult["repositories"][number];

/** The most bytes of a `.git` file the scan reads: a ref holds one line, a config stays small. */
const MAX_REF_BYTES = 4096;
const MAX_CONFIG_BYTES = 64 * 1024;

const HEAD_BRANCH = /^ref: refs\/heads\/(\S+)\s*$/u;
const ORIGIN_DEFAULT = /^ref: refs\/remotes\/origin\/(\S+)\s*$/u;

/** A regular file of at most `maximumBytes`, read as text; none for anything else. */
const readSmall = (path: string, maximumBytes: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    if (info.type !== "File" || Number(info.size) > maximumBytes)
      return Option.none<string>();
    return Option.some(yield* fs.readFileString(path));
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/** The `url` of `[remote "origin"]` in a Git config; a later value wins, as in Git. */
export const originUrlOf = (config: string): string | undefined =>
  config
    .split(/\r?\n/u)
    .reduce<{ readonly inOrigin: boolean; readonly url?: string }>(
      (state, raw) => {
        const line = raw.trim();
        if (line.startsWith("["))
          return {
            inOrigin: /^\[remote\s+"origin"\]$/u.test(line),
            ...(state.url === undefined ? {} : { url: state.url }),
          };
        const match = /^url\s*=\s*(.+)$/u.exec(line);
        return state.inOrigin && match?.[1] !== undefined
          ? { inOrigin: true, url: match[1].trim() }
          : state;
      },
      { inOrigin: false },
    ).url;

const firstMatch = (text: Option.Option<string>, pattern: RegExp) =>
  Option.flatMap(text, (value) =>
    Option.fromNullishOr(pattern.exec(value)?.[1]),
  );

/** When `path` last changed, as a UTC timestamp; none when the scan cannot read it. */
const changedAt = (path: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const info = yield* fs.stat(path);
    return Option.map(info.mtime, (date) => date.toISOString());
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()));

/** The optional fields of a repository, each present when its `.git` says it. */
const optionalFields = (found: {
  readonly branch: Option.Option<string>;
  readonly remote: Option.Option<NonNullable<DiscoveredRepository["remote"]>>;
  readonly touched: Option.Option<string>;
}): Pick<DiscoveredRepository, "branch" | "lastActivityAt" | "remote"> => ({
  ...Option.match(found.branch, {
    onNone: () => ({}),
    onSome: (branch) => ({ branch }),
  }),
  ...Option.match(found.touched, {
    onNone: () => ({}),
    onSome: (lastActivityAt) => ({ lastActivityAt }),
  }),
  ...Option.match(found.remote, {
    onNone: () => ({}),
    onSome: (remote) => ({ remote }),
  }),
});

/**
 * What the `.git` folder of `folder` says about the repository: the remote's
 * host and path, the default branch, when `HEAD` last moved. It reads
 * `HEAD`, `config`, `refs/remotes/origin/HEAD` and the times of `logs/HEAD`
 * and `.git` alone, never a file of the working tree.
 */
export const readRepository = (folder: string) =>
  Effect.gen(function* () {
    const git = join(folder, ".git");
    const head = yield* readSmall(join(git, "HEAD"), MAX_REF_BYTES);
    const config = yield* readSmall(join(git, "config"), MAX_CONFIG_BYTES);
    const origin = join(git, "refs", "remotes", "origin", "HEAD");
    const originHead = yield* readSmall(origin, MAX_REF_BYTES);
    const moved = yield* changedAt(join(git, "logs", "HEAD"));
    const touched = Option.isSome(moved) ? moved : yield* changedAt(git);
    const branch = Option.orElse(firstMatch(originHead, ORIGIN_DEFAULT), () =>
      firstMatch(head, HEAD_BRANCH),
    );
    const remote = Option.flatMap(config, (text) =>
      Option.fromNullishOr(parseRemoteUrl(originUrlOf(text) ?? "")),
    );
    const repository: DiscoveredRepository = {
      name: basename(folder),
      path: folder,
      ...optionalFields({ branch, remote, touched }),
    };
    return repository;
  });
