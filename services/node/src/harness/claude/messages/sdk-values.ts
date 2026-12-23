/**
 * The Agent SDK's wire types use `null` for "absent"; Maia source avoids the
 * literal, so SDK-facing code takes the value from here.
 */
export const sdkNull: null = JSON.parse("null");
