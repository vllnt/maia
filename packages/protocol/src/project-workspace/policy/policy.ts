export const MAX_PROJECT_CONTEXT_NOTE_BODY_BYTES = 4096;
export const MAX_PROJECT_CONTEXT_NOTES_PER_PROJECT = 1024;
/**
 * The most UTF-8 bytes a Project's instructions document may hold. It equals
 * the Agent instruction cap, so the document and an Agent's instruction
 * together stay far inside one executor input.
 */
export const MAX_PROJECT_INSTRUCTIONS_BYTES = 16_384;
/** The change stream of one Project's instructions; a record names the Project by its ID. */
export const PROJECT_INSTRUCTIONS_AGGREGATE_TYPE = "project-instructions";
export const MAX_WORKSPACE_MEMBERSHIPS = 32;

/** The most UTF-8 bytes one knowledge file of a Project may hold (1 MiB). */
export const MAX_PROJECT_KNOWLEDGE_FILE_BYTES = 1_048_576;
/** The most knowledge files a Project may hold. */
export const MAX_PROJECT_KNOWLEDGE_FILES = 256;
/** The most UTF-8 bytes all knowledge files of a Project may hold together (16 MiB). */
export const MAX_PROJECT_KNOWLEDGE_BYTES = 16_777_216;
/** A set of up to 16 KiB rides in each Session's turn context; a larger set needs a search. */
export const PROJECT_KNOWLEDGE_CONTEXT_BYTES = 16_384;
/** The most raw bytes one upload chunk carries (512 KiB); its base64 form stays inside the Node API body bound. */
export const MAX_PROJECT_KNOWLEDGE_CHUNK_BYTES = 524_288;
/** The most hits one knowledge search returns. */
export const MAX_PROJECT_KNOWLEDGE_SEARCH_HITS = 20;
/** The hits a knowledge search returns when the caller omits `limit`. */
export const DEFAULT_PROJECT_KNOWLEDGE_SEARCH_HITS = 5;
/** The most UTF-8 bytes of file text one search hit shows. */
export const MAX_PROJECT_KNOWLEDGE_SNIPPET_BYTES = 512;
/** A search term needs at least three characters, the length of the runs the index matches. */
export const MIN_PROJECT_KNOWLEDGE_TERM_CHARACTERS = 3;

/** The most folders one `project.discover` may name besides the default ones. */
export const MAX_PROJECT_DISCOVER_ROOTS = 8;
/** The most repositories one `project.discover` answers. */
export const MAX_PROJECT_DISCOVER_REPOSITORIES = 500;

/** The most branches one `workspace.branches.list` page returns. */
export const MAX_WORKSPACE_BRANCHES_PAGE = 100;
/** The most UTF-8 bytes of a branch name, a branch cursor or a branch query. */
export const MAX_WORKSPACE_BRANCH_NAME_BYTES = 1024;

/**
 * The code hosts Maia supports today, each with the one host name it answers
 * for. A second host is one more row here and one Node adapter; a
 * self-hosted instance of a known kind stays `unknown` until a configured
 * connection names its host.
 */
export const KNOWN_CODE_HOSTS = [
  { host: "github.com", kind: "github" },
] as const;

/** The most pull requests or issues one code host list page returns. */
export const MAX_CODE_HOST_LIST_PAGE = 50;
/** The most labels and the most assignees one issue shows. */
export const MAX_CODE_HOST_LIST_LABELS = 10;
