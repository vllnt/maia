import {
  type BrowserNode,
  formatInstant,
  type PanelPasskey,
  relativeText,
} from "..";

export type PasskeyRow = {
  readonly detail: string;
  readonly name: string;
  readonly passkeyId: string;
  readonly thisDevice: boolean;
};

/** What a row of the list says: when the passkey began and when it last signed someone in. */
export const passkeyRow = (passkey: PanelPasskey, now: number): PasskeyRow => {
  const used =
    passkey.lastUsedAt === undefined
      ? "Never used"
      : `Last used ${relativeText(passkey.lastUsedAt, now) ?? formatInstant(passkey.lastUsedAt)}`;
  return {
    detail: `Created ${formatInstant(passkey.createdAt)} · ${used}`,
    name: passkey.name,
    passkeyId: passkey.passkeyId,
    thisDevice: passkey.thisDevice,
  };
};

/** The host of an address; none for text that is not an address. */
export const hostOf = (origin: string): string | undefined =>
  URL.canParse(origin) ? new URL(origin).host : undefined;

/** The host of the Node this browser has signed in to, the one its passkeys work on. */
export const passkeyHost = (
  nodes: readonly BrowserNode[],
): string | undefined =>
  hostOf(nodes.find(({ current }) => current)?.origin ?? "");

/** The line that tells where a passkey works: it binds to the host of the Node's panel. */
export const hostText = (host?: string): string =>
  host === undefined
    ? "Passkeys work only on the address of this Node"
    : `Passkeys work only on ${host}`;
