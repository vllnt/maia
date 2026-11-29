export const SESSION_STREAM_SCHEMA_VERSION = "maia.session-stream/v1";

/** The item kinds every harness adapter maps its native stream onto. */
export const SESSION_ITEM_KINDS = [
  "message",
  "reasoning",
  "tool_call",
  "command",
  "file_change",
  "approval_request",
  "error",
  "usage",
  "html",
] as const;

/** A message or reasoning summary, and one coalesced delta. */
export const MAX_SESSION_ITEM_TEXT_BYTES = 32_768;
/** Command or tool output kept on an item. */
export const MAX_SESSION_ITEM_OUTPUT_BYTES = 16_384;
/** A command line, tool arguments or an approval summary. */
export const MAX_SESSION_ITEM_FIELD_BYTES = 8192;
export const MAX_SESSION_ITEM_PATH_BYTES = 512;
export const MAX_SESSION_ITEM_FILE_CHANGES = 32;
/** All diffs of one file-change item together. */
export const MAX_SESSION_ITEM_DIFF_BYTES = 32_768;
/**
 * The HTML text an `html` item carries. Like a message or a diff, it fits one
 * attach frame at JSON's worst escaping; a larger page is a file reference
 * alone.
 */
export const MAX_SESSION_ITEM_HTML_BYTES = 32_768;
/** The largest HTML file an `html` item refers to; the Node digests no larger one. */
export const MAX_SESSION_HTML_FILE_BYTES = 8 * 1024 * 1024;
/** A namespaced harness extension, as encoded JSON. */
export const MAX_SESSION_ITEM_EXTENSION_BYTES = 4096;
/** Items one Session may hold open; the ingest closes the oldest first. */
export const MAX_SESSION_OPEN_ITEMS = 8;

/** Records one attach frame carries. */
export const MAX_SESSION_ATTACH_BATCH_RECORDS = 64;
/** Above either bound, attach answers with a bounded snapshot instead. */
export const MAX_SESSION_ATTACH_REPLAY_RECORDS = 1000;
export const MAX_SESSION_ATTACH_REPLAY_BYTES = 8 * 1024 * 1024;
