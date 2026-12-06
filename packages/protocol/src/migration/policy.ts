/**
 * The items one `migration.plan.check` takes: a migration file holds at most
 * 64 items in each of the four classes the check covers.
 */
export const MAX_MIGRATION_CHECK_ITEMS = 256;

/** The longest refusal reason or fix a check answers with. */
export const MAX_MIGRATION_CHECK_TEXT = 2048;
