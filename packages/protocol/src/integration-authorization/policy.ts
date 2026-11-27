export const MAX_INTEGRATION_AUTHORIZATION_PLAN_BYTES = 8 * 1024;
export const MAX_INTEGRATION_AUTHORIZATION_STATUS_RESULT_BYTES = 2 * 1024;
/**
 * The most unsettled permits a result counts for one authorization: eight
 * per owner kind, and an authorization has at most two, a Session's and a
 * read probe's (D-372). Both kinds shared one bound of 8 before.
 */
export const MAX_INTEGRATION_AUTHORIZATION_UNSETTLED_PERMITS = 16;
export const MAX_PI_RPC_PACKAGE_CLOSURE_ENTRIES = 16_384;
