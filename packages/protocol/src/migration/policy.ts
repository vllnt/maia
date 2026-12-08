/**
 * The items one `migration.plan.check` takes: a migration file holds at most
 * 64 items in each of the four classes the check covers.
 */
export const MAX_MIGRATION_CHECK_ITEMS = 256;

/** The longest refusal reason or fix a check answers with. */
export const MAX_MIGRATION_CHECK_TEXT = 2048;

/**
 * A check's refusal of an agent or routine whose executor cannot run a
 * Session on the Node yet, such as one whose binary no person approved. The
 * create alone would succeed and the first run fail, so the plan gives
 * this code; no create does.
 */
export const MIGRATION_EXECUTOR_UNAVAILABLE_CODE = "executor_unavailable";
