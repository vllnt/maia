/** The platform's WHATWG fetch, the default of the public `NodeApiTransportOptions.fetch`. */
export const platformFetch = (): typeof globalThis.fetch | undefined =>
  globalThis.fetch;
