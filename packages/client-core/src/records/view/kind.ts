import { Effect, type Option } from "effect";

import type { PresentationError } from "../../presentation/index.js";

import {
  type Carry,
  type Held,
  listed,
  MAX_HELD_RECORDS,
  type Snapshot,
} from "./held.js";
import type { RecordsService } from "./service.js";

/** Most records the Node returns in one page of any records list. */
const PAGE_SIZE = 100;

/** One page of a records list, in the order the Node listed it. */
export type RecordsPage<TRecord> = {
  readonly nextCursor?: string;
  readonly records: readonly TRecord[];
};

/** The page of a list result, with no `nextCursor` key on the last page. */
export const pageOf = <TRecord>(
  records: readonly TRecord[],
  nextCursor: string | undefined,
): RecordsPage<TRecord> =>
  nextCursor === undefined ? { records } : { nextCursor, records };

/** What one record type adds to the generic view: how to list, show and identify it. */
export type RecordsKind<TRecord> = {
  /** The name the Node's change feed gives records of this type. */
  readonly aggregateType: string;
  /** Keeps detail a newer list row lacks, such as a routine's fire history. */
  readonly carry?: Carry<TRecord>;
  readonly id: (record: TRecord) => string;
  /**
   * Whether the view's scope holds the record. The change feed names every
   * record of the type, so the view ignores a read of one outside the scope.
   */
  readonly inScope: (record: TRecord) => boolean;
  readonly list: (
    api: RecordsService,
    page: { readonly afterCursor?: string; readonly limit: number },
  ) => Effect.Effect<RecordsPage<TRecord>, PresentationError>;
  /** The Node's revision of the record, a decimal string. */
  readonly revision: (record: TRecord) => string;
  /** `None` when the Node holds no such record. */
  readonly show: (
    api: RecordsService,
    id: string,
  ) => Effect.Effect<Option.Option<TRecord>, PresentationError>;
};

/** The list read number `seq` of one view. */
export type ListRead<TRecord> = {
  readonly api: RecordsService;
  readonly kind: RecordsKind<TRecord>;
  readonly seq: number;
};

type Pages<TRecord> = {
  readonly held: readonly Held<TRecord>[];
  readonly more: boolean;
};

const readPages = <TRecord>(
  read: ListRead<TRecord>,
  held: readonly Held<TRecord>[],
  cursor?: string,
): Effect.Effect<Pages<TRecord>, PresentationError> => {
  const { api, kind, seq } = read;
  const request =
    cursor === undefined
      ? { limit: PAGE_SIZE }
      : { afterCursor: cursor, limit: PAGE_SIZE };
  return kind.list(api, request).pipe(
    Effect.flatMap((page) => {
      const all = [
        ...held,
        ...page.records.map((record): Held<TRecord> => ({
          id: kind.id(record),
          record,
          revision: kind.revision(record),
          seq,
        })),
      ];
      return page.nextCursor === undefined || all.length >= MAX_HELD_RECORDS
        ? Effect.succeed({ held: all, more: page.nextCursor !== undefined })
        : readPages(read, all, page.nextCursor);
    }),
  );
};

/**
 * Reads the list page by page, up to the cap, as the snapshot of the Node
 * instance that answers.
 */
export const readSnapshot = <TRecord>(
  read: ListRead<TRecord>,
): Effect.Effect<Snapshot<TRecord>, PresentationError> =>
  Effect.gen(function* () {
    const instanceId = yield* read.api.instance;
    const { held, more } = yield* readPages(read, []);
    return listed({ held, instanceId, more, seq: read.seq });
  });
