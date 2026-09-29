import type { Credential, CredentialStore } from "@earendil-works/pi-ai";

export type MaiaAgentProviderCredential = {
  readonly auth: Extract<Credential, { readonly type: "oauth" }>;
  readonly providerId: string;
};

export const createMemoryCredentials = (
  credential: MaiaAgentProviderCredential | undefined,
): CredentialStore => {
  const data = new Map<string, Credential>(
    credential === undefined ? [] : [[credential.providerId, credential.auth]],
  );
  return {
    delete: (providerId) => {
      data.delete(providerId);
      return Promise.resolve();
    },
    list: () =>
      Promise.resolve(
        [...data.entries()].map(([providerId, value]) => ({
          providerId,
          type: value.type,
        })),
      ),
    modify: (providerId, fn) =>
      fn(data.get(providerId)).then((next) => {
        if (next === undefined) {
          data.delete(providerId);
          return next;
        }
        data.set(providerId, next);
        return next;
      }),
    read: (providerId) => Promise.resolve(data.get(providerId)),
  };
};
