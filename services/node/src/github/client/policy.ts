/** Where the Node reads GitHub; an Enterprise Server host is not supported. */
export const GITHUB_API_BASE = "https://api.github.com";

/** The Node polls every watched pull request this often, by its clock. */
export const POLL_INTERVAL_SECONDS = 60;

/**
 * After GitHub limits a reader's rate, its next read waits 2, then 4, then 8
 * intervals, and 16 at most, so it skips 1, 3, 7 and then 15 polls; the next
 * reading resets it.
 */
export const MAX_BACKOFF_INTERVALS = 16;

/**
 * An open pull request's poll reads its timeline for merge queue events on
 * its first poll and every fifth after, and on the first poll after its head
 * moved.
 */
export const QUEUE_READ_EVERY_POLLS = 5;

/**
 * Pull requests the Node polls at once. A poll makes five requests, and one
 * in five adds a timeline read, so 5.2 on average: fifteen pull requests
 * every minute spend about 4,680 requests an hour, inside the 5,000 an App
 * installation may make.
 */
export const MAX_WATCHED_LINKS = 15;

/**
 * Of those, the pull requests the Node polls through the host's `gh`. The
 * person's sign-in shares its 5,000 requests an hour with everything else they
 * and their agents run, so four pull requests spend about 1,248 of them.
 */
export const MAX_HOST_WATCHED_LINKS = 4;

/**
 * After eight reads of a pull request in a row find nothing or meet a
 * refusal, every armed `pull_request` trigger on it fails with
 * `target_unreadable`: eight minutes at one poll a minute.
 */
export const MAX_UNREADABLE_READS = 8;

/** One poll reads a pull request, its check runs, two comment lists, its reviews and at times its timeline, each up to this size. */
export const READ_PAGE_SIZE = 100;

/** The Node cuts a comment it hands to a Session to this length in characters, and to this length in bytes once escaped. */
export const MAX_COMMENT_CHARS = 2000;
export const MAX_COMMENT_BYTES = 2048;

/** Each request has a size bound and a time bound. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const REQUEST_DEADLINE = "15 seconds";

/** GitHub accepts an App token request for a JWT valid at most ten minutes. */
export const JWT_LIFETIME_SECONDS = 9 * 60;
/** The Node asks for a new installation token this long before the old one expires. */
export const TOKEN_REFRESH_MARGIN_SECONDS = 60;

/** The Node refuses an App key of fewer modulus bits than this. */
export const MINIMUM_KEY_BITS = 2048;

/** A code host list or access answer stays fresh this long; past it the Node answers from its cache and reads again in the background. */
export const CODE_HOST_FRESH_SECONDS = 30;
/** Past this age the Node never answers from its cache: it reads the code host first. */
export const CODE_HOST_MAX_STALE_SECONDS = 300;
/**
 * Code host reads the Node starts each minute, for every repository
 * together. At this pace they spend at most 1,800 of the 5,000 GraphQL
 * points an hour `gh`'s sign-in has, and leave the rest to the person.
 */
export const CODE_HOST_READS_PER_MINUTE = 30;
/** Cached answers the Node keeps, for every repository together; the oldest goes first. */
export const CODE_HOST_CACHE_ENTRIES = 128;
