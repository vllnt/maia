/** How long a knowledge preview stays confirmable. */
export const PROJECT_KNOWLEDGE_PREVIEW_TTL_MS = 30_000;

/** How long a confirmed upload accepts chunks before the Node discards it. */
export const PROJECT_KNOWLEDGE_UPLOAD_TTL_MS = 10 * 60_000;

/** The uploads one Project keeps open at once, so staged bytes stay bounded. */
export const MAX_OPEN_PROJECT_KNOWLEDGE_UPLOADS = 4;

/** The terms one search uses; further terms add nothing a bounded search needs. */
export const MAX_PROJECT_KNOWLEDGE_SEARCH_TERMS = 8;
