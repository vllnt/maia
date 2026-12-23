import * as Schema from "effect/Schema";

import {
  aggregateRevisionEffectSchema,
  protocolIdentifierEffectSchema as id,
} from "../../envelope/effect-schema.js";

/** The published name of a Page document; `project.page.show` returns it as `schema`. */
export const PROJECT_PAGE_SCHEMA_VERSION = "maia.page/v1";
/** Receipts and journal events of a Page name this target type and the Page's id. */
export const PROJECT_PAGE_AGGREGATE_TYPE = "project_page";
/** A Project's Page order keeps its own revision: a move's journal event names this type and the Project's id. */
export const PROJECT_PAGE_ORDER_AGGREGATE_TYPE = "project_page_order";
/** The slug of the Page the Node creates with every Project; nobody archives it. */
export const PROJECT_PAGE_HOME_SLUG = "home";

export const MAX_PROJECT_PAGE_BLOCKS = 32;
/** Active Pages of one Project. */
export const MAX_PROJECT_PAGES = 32;
/** Pages of one Project, archived ones included: archive never deletes. */
export const MAX_PROJECT_PAGES_TOTAL = 128;
const MAX_PROJECT_PAGE_SLUG_LENGTH = 48;
export const MAX_PROJECT_PAGE_TITLE_LENGTH = 120;
export const MAX_PROJECT_PAGE_PURPOSE_LENGTH = 280;
export const MAX_PROJECT_PAGE_MARKDOWN_BYTES = 16 * 1024;
/** The Sessions an actor's parent chain names, nearest parent first. */
export const MAX_PROJECT_PAGE_PARENT_CHAIN = 8;
const MAX_GRANT_LENGTH = 136;
/** The grants one block's `editors` names. */
export const MAX_PROJECT_PAGE_EDITORS = 8;
export const MAX_PROJECT_PAGE_BINDING_ROWS = 50;

/**
 * The reads a `live` block may bind (`PAGE_BINDABLE_READS`). Each is a
 * `risk: read` operation; a protocol test proves the risk. The Node
 * evaluates a binding as the reader, with the Page's Project, so a Page never
 * widens what its reader may see. `goal.show` stays for stored Pages and
 * evaluates as `goal.list`.
 */
export const PAGE_BINDABLE_READS = [
  "board.task.list",
  "goal.list",
  "goal.show",
  "inbox.list",
  "pr.status",
  "routine.list",
  "session.list",
] as const;

/** How the app renders a `live` block's rows. */
export const PROJECT_PAGE_LIVE_VIEWS = [
  "board",
  "goal",
  "inbox",
  "pull-requests",
  "routines",
  "sessions",
  "status",
  "table",
] as const;

export const PROJECT_PAGE_BLOCK_TYPES = [
  "callout",
  "chart",
  "kv",
  "links",
  "live",
  "markdown",
  "metric",
  "status",
  "table",
] as const;

/** One line of plain text: no control character. */
export const line = (maximum: number) =>
  Schema.String.check(
    Schema.isBetweenLength(1, maximum),
    Schema.isPattern(/^[^\p{Cc}]+$/u),
  );

/** `release`, `home`: lowercase words joined by single hyphens. */
export const projectPageSlugEffectSchema = Schema.String.check(
  Schema.isBetweenLength(1, MAX_PROJECT_PAGE_SLUG_LENGTH),
  Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
);
export const projectPageTitleEffectSchema = line(MAX_PROJECT_PAGE_TITLE_LENGTH);
/** One sentence: why the Page or block exists. */
export const projectPagePurposeEffectSchema = line(
  MAX_PROJECT_PAGE_PURPOSE_LENGTH,
);
/** A block id a caller picks, such as `blk_ci`; never reused within its Page. */
export const projectPageBlockIdEffectSchema = Schema.String.check(
  Schema.isBetweenLength(5, 64),
  Schema.isPattern(/^blk_[a-z0-9][a-z0-9_-]*$/u),
);
/** A revision: the first is 1, and each change adds one. */
export const projectPageRevisionEffectSchema =
  aggregateRevisionEffectSchema.check(Schema.isPattern(/^[1-9]\d*$/u));

/**
 * Who keeps a block current: `person:<id>`, `agent:<agent-id>`,
 * `session:<id>`, or `node` for a block the Node keeps. A grant names the
 * Agent so that a new Session of it keeps the block: the Node matches
 * `agent:<agent-id>` to the Agent it recorded the Session starting from.
 */
export const projectPageGrantEffectSchema = Schema.String.check(
  Schema.isBetweenLength(4, MAX_GRANT_LENGTH),
  Schema.isPattern(
    /^(?:node|person:[A-Za-z0-9][A-Za-z0-9._:-]*|session:[A-Za-z0-9][A-Za-z0-9._:-]*|agent:[a-z0-9][a-z0-9_.-]*)$/u,
  ),
);

/** The longest author name a read returns; a longer one ends in an ellipsis. */
export const MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH = 240;

/**
 * Who made a revision: the principal, and when a Session acted, that Session,
 * its Agent, its parent chain and the routine whose fire drove its turn. The
 * Node sets every field from the credential and its own records, never from
 * a request. `node` made the default Home. `name` is never stored: a read
 * adds it, the Session's current title (with the routine), the person, a
 * bot or the Node, so every client prints the same name.
 */
export const projectPageActorEffectSchema = Schema.Struct({
  agent: Schema.optional(line(64)),
  name: Schema.optional(line(MAX_PROJECT_PAGE_AUTHOR_NAME_LENGTH)),
  parentChain: Schema.optional(
    Schema.Array(id).check(Schema.isMaxLength(MAX_PROJECT_PAGE_PARENT_CHAIN)),
  ),
  principal: Schema.Struct({
    id,
    kind: Schema.Literals(["bot", "node", "person"]),
  }),
  routineId: Schema.optional(id),
  sessionId: Schema.optional(id),
});
