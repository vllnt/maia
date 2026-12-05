/** The live lane publishes at once on a wake, then at most this often while records keep coming. */
export const SESSION_STREAM_LIVE_COALESCE_MILLISECONDS = 33;
/** The durable lane commits every pending record in one transaction per period. */
export const SESSION_STREAM_DURABLE_PERIOD_MILLISECONDS = 400;
/** Records committed together; a larger backlog takes more periods. */
export const SESSION_STREAM_DURABLE_BATCH_RECORDS = 4096;
/**
 * Durable records one Session may hold in memory while the store fails; the
 * hub drops the oldest first and logs the loss.
 */
export const SESSION_STREAM_MAX_PENDING_DURABLE_RECORDS = 16_384;
export const SESSION_STREAM_MAX_PENDING_DURABLE_BYTES = 32 * 1024 * 1024;
/** Retries of a failing store wait at most 2^5 × 400 ms (12.8 s). */
export const SESSION_STREAM_MAX_BACKOFF_DOUBLINGS = 5;
/** Records and encoded bytes queued for one attachment before it must resync. */
export const SESSION_ATTACH_QUEUE_RECORDS = 256;
export const SESSION_ATTACH_QUEUE_BYTES = 2 * 1024 * 1024;
/** The open-item text a `synchronized` frame carries in total. */
export const SESSION_ATTACH_OPEN_TEXT_BYTES = 96 * 1024;
