export const MAIA_PROTOCOL_VERSION = "maia.protocol/v1alpha1" as const;

export const PROTOCOL_IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;

export const PROTOCOL_ERROR_CODE_PATTERN =
  /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u;
