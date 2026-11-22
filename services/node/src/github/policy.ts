/** Where the Node reads GitHub; an Enterprise Server host is not supported. */
export const GITHUB_API_BASE = "https://api.github.com";

/** The Node polls every watched pull request this often, by its clock. */
export const POLL_INTERVAL_SECONDS = 60;

/**
 * Pull requests the Node polls at once. A poll makes four requests, so
 * twenty pull requests every minute spend 4,800 requests an hour, inside the
 * 5,000 an installation may make.
 */
export const MAX_WATCHED_LINKS = 20;

/** One poll reads a pull request, its check runs and two comment lists, each up to this size. */
export const READ_PAGE_SIZE = 100;

/** The Node cuts a comment it hands to a Session to this length in characters, and to this length in bytes once escaped. */
export const MAX_COMMENT_CHARS = 2000;
export const MAX_COMMENT_BYTES = 2048;

/** One wake turn stays under the 16 KiB a turn may carry; events that do not fit wait for the next poll. */
export const MAX_WAKE_BYTES = 12 * 1024;

/** Each request has a size bound and a time bound. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;
export const REQUEST_DEADLINE = "15 seconds";

/** GitHub accepts an App token request for a JWT valid at most ten minutes. */
export const JWT_LIFETIME_SECONDS = 9 * 60;
/** The Node asks for a new installation token this long before the old one expires. */
export const TOKEN_REFRESH_MARGIN_SECONDS = 60;

/** The Node refuses an App key of fewer modulus bits than this. */
export const MINIMUM_KEY_BITS = 2048;
