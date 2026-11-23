/** Most records one view holds. A longer list loses its tail and sets `truncated`. */
export const MAX_HELD_RECORDS = 500;

/** Why a view read its whole list again instead of applying one change. */
export type ReloadReason = "instance-changed" | "resync" | "subscription-lost";

/**
 * One record as a read of the Node returned it. `seq` counts the reads in the
 * order the view issued them, so a late answer differs from a newer one even
 * when both name the same revision.
 */
export type Held<TRecord> = {
  readonly id: string;
  readonly record: TRecord;
  /** The Node's revision, a decimal string. */
  readonly revision: string;
  readonly seq: number;
};

/**
 * The records one load of the list produced, and what the later changes did
 * to them. A view's collection holds it as its page.
 */
export type Snapshot<TRecord> = {
  /** The Node process instance that answered the list read. */
  readonly instanceId: string;
  /**
   * Set on the snapshot a reload produced. A read of one record keeps it; the
   * next read of the whole list replaces it.
   */
  readonly reload?: ReloadReason;
  readonly rows: ReadonlyMap<string, Held<TRecord>>;
  /** The sequence number of the list read. */
  readonly seq: number;
  /** A limit cut the list, so the rows omit some records the Node holds. */
  readonly truncated: boolean;
};

/** Keeps the fire history or other detail a newer list row lacks. */
export type Carry<TRecord> = (held: TRecord, read: TRecord) => TRecord;

type Options<TRecord> = {
  readonly cap?: number;
  readonly carry?: Carry<TRecord>;
};

/**
 * Whether a read may replace the copy the view holds: it names a newer
 * revision, or the same revision and the view issued it later. An older
 * revision never replaces a newer one, whatever order the answers arrive in.
 */
export const admits = <TRecord>(
  held: Held<TRecord> | undefined,
  read: Held<TRecord>,
): boolean => {
  if (held === undefined) return true;
  const revision = BigInt(read.revision);
  const known = BigInt(held.revision);
  return revision > known || (revision === known && read.seq > held.seq);
};

/** Whether the snapshot already holds `revision`, or a newer one, of a record. */
export const holdsRevision = <TRecord>(
  snapshot: Snapshot<TRecord>,
  id: string,
  revision: string,
): boolean => {
  const held = snapshot.rows.get(id);
  return held !== undefined && BigInt(held.revision) >= BigInt(revision);
};

const replaced = <TRecord>(
  held: Held<TRecord> | undefined,
  read: Held<TRecord>,
  carry: Carry<TRecord> | undefined,
): Held<TRecord> =>
  held === undefined || carry === undefined
    ? read
    : { ...read, record: carry(held.record, read.record) };

/**
 * The snapshot of one list read, from the records its pages returned in the
 * order the Node listed them. It holds at most `cap` records and sets
 * `truncated` when the Node had more, whether the cap or the page limit
 * stopped the read.
 */
export const listed = <TRecord>(
  input: {
    readonly held: readonly Held<TRecord>[];
    readonly instanceId: string;
    readonly more: boolean;
    readonly seq: number;
  },
  cap: number = MAX_HELD_RECORDS,
): Snapshot<TRecord> => {
  const unique = input.held.reduce(
    (rows, read) =>
      admits(rows.get(read.id), read) ? rows.set(read.id, read) : rows,
    new Map<string, Held<TRecord>>(),
  );
  return {
    instanceId: input.instanceId,
    rows: new Map([...unique].slice(0, cap)),
    seq: input.seq,
    truncated: input.more || unique.size > cap,
  };
};

/**
 * Applies one read the Node answered. A record the snapshot does not hold
 * joins it unless the cap stops it, which sets `truncated`. It returns the
 * same snapshot when the read changes nothing. A read of one record is not a
 * new snapshot, so the reload marker stays.
 */
export const applyRead = <TRecord>(
  snapshot: Snapshot<TRecord>,
  read: Held<TRecord>,
  options: Options<TRecord> = {},
): Snapshot<TRecord> => {
  const held = snapshot.rows.get(read.id);
  if (!admits(held, read)) return snapshot;
  if (
    held === undefined &&
    snapshot.rows.size >= (options.cap ?? MAX_HELD_RECORDS)
  )
    return snapshot.truncated ? snapshot : { ...snapshot, truncated: true };
  return {
    ...snapshot,
    rows: new Map(snapshot.rows).set(
      read.id,
      replaced(held, read, options.carry),
    ),
  };
};

/**
 * Removes a record the Node reports it no longer holds, unless a later read
 * saw the record since. The reload marker stays, as it does for `applyRead`.
 */
export const removeRead = <TRecord>(
  snapshot: Snapshot<TRecord>,
  id: string,
  seq: number,
): Snapshot<TRecord> => {
  const held = snapshot.rows.get(id);
  if (held === undefined || held.seq >= seq) return snapshot;
  const rows = new Map(snapshot.rows);
  rows.delete(id);
  return { ...snapshot, rows };
};

/**
 * Settles a fresh list against the snapshot on screen. Another Node instance
 * answers for itself, and the snapshot names the change of instance. On the
 * same instance no row rolls back: each id keeps the copy `admits` prefers,
 * and a record that the older snapshot alone holds stays when a read issued
 * after the fresh list saw it, since that list cannot have seen the record.
 */
export const settle = <TRecord>(
  current: Snapshot<TRecord> | undefined,
  fresh: Snapshot<TRecord>,
  options: Options<TRecord> = {},
): Snapshot<TRecord> => {
  if (current === undefined) return fresh;
  if (current.instanceId !== fresh.instanceId)
    return { ...fresh, reload: "instance-changed" };
  const merged = new Map(
    [...fresh.rows].map(([id, read]): [string, Held<TRecord>] => {
      const held = current.rows.get(id);
      return [
        id,
        held !== undefined && !admits(held, read)
          ? held
          : replaced(held, read, options.carry),
      ];
    }),
  );
  const newer = [...current.rows.values()].filter(
    (held) => !merged.has(held.id) && held.seq > fresh.seq,
  );
  const settled = newer.reduce<Snapshot<TRecord>>(
    (snapshot, held) => applyRead(snapshot, held, options),
    { ...fresh, rows: merged },
  );
  return fresh.reload === undefined
    ? settled
    : { ...settled, reload: fresh.reload };
};
