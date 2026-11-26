import type {
  SessionAttachSubscribe,
  SessionOpenItem,
  SessionStreamRecord,
} from "@maiaos/protocol";

/** The `session.attach` subscribe message without its credential. */
export type SessionWatchSubscribe = Omit<
  SessionAttachSubscribe,
  "authentication"
>;

/** The position after one exact record of one Session stream epoch. */
export type SessionStreamCursor = NonNullable<
  SessionWatchSubscribe["parameters"]["after"]
>;

/**
 * What a client folds into its copy of one Session's transcript: records in
 * sequence order, the items still open once it caught up, or a `resync` that
 * tells it to drop what it holds because the records that follow rebuild it.
 */
export type SessionWatchItem =
  | {
      readonly kind: "records";
      readonly records: readonly SessionStreamRecord[];
    }
  | { readonly kind: "resync" }
  | {
      readonly kind: "synchronized";
      readonly openItems: readonly SessionOpenItem[];
      readonly sequence: number;
    };
