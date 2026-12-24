/** What a confirmation repeats from its preview, the previewed cap and flag included. */
export const confirmationOf = (preview: {
  readonly commandId: string;
  readonly includeIntegrations?: boolean;
  readonly inputDigest: string;
  readonly maxConcurrentSessions?: number;
  readonly proof: string;
}) => ({
  commandId: preview.commandId,
  ...(preview.includeIntegrations === undefined
    ? {}
    : { includeIntegrations: preview.includeIntegrations }),
  inputDigest: preview.inputDigest,
  ...(preview.maxConcurrentSessions === undefined
    ? {}
    : { maxConcurrentSessions: preview.maxConcurrentSessions }),
  proof: preview.proof,
});
