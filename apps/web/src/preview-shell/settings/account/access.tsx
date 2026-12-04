"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";

import { BrowsersBlock } from "../browsers";
import { PasskeysBlock, SIGN_IN_LINE } from "../passkeys";

import {
  deviceListOf,
  deviceNameOf,
  PAIRING_STATE,
  pairingExpiry,
  pairingOfCaller,
  ROLE_LABEL,
} from "./identity";
import { SignOutDialog } from "./sign-out";

import { StatusChip } from "..";
import {
  Block,
  formatInstant,
  hasParts,
  Item,
  ItemList,
  MEDIUM,
  META_TEXT,
  Notice,
  type Pairing,
  PRIMARY,
  ROW_TEXT,
  SECONDARY,
  type WithParts,
} from "..";
/** What the account pages read: who signed in, the paired devices and the Node. */
type AccountData = WithParts<"context" | "node" | "pairings">;

/** One paired device: its name, role, when it signed in (this browser's) and its expiry. */
const DeviceItem = ({
  caller,
  now,
  pairing,
}: {
  readonly caller?: Pairing;
  readonly now: number;
  readonly pairing: Pairing;
}) => {
  const state = PAIRING_STATE[pairing.state];
  const name = deviceNameOf(pairing, caller);
  const meta = [
    ROLE_LABEL[pairing.role],
    ...(pairing === caller
      ? [`Signed in ${formatInstant(pairing.createdAt)}`]
      : []),
    pairingExpiry(pairing, now),
  ].join(" · ");
  return (
    <Item className="flex items-center gap-x-3">
      <div className="min-w-0 flex-1">
        <p className={cn("truncate", ROW_TEXT, MEDIUM, PRIMARY)} title={name}>
          {name}
        </p>
        <p className={cn("truncate", META_TEXT, SECONDARY)} title={meta}>
          {meta}
        </p>
      </div>
      <StatusChip tone={state.tone}>{state.label}</StatusChip>
    </Item>
  );
};

/**
 * The paired devices: this browser first, then the newest that can sign in,
 * and the older, expired and revoked ones folded under one line.
 */
const Devices = ({ data }: { readonly data: AccountData }) => {
  const caller = pairingOfCaller(data.context, data.pairings);
  const { folded, shown } = deviceListOf(data.pairings, caller);
  const item = (pairing: Pairing) => (
    <DeviceItem
      {...(caller === undefined ? {} : { caller })}
      key={pairing.pairingId}
      now={data.now}
      pairing={pairing}
    />
  );
  return (
    <Block count={data.pairings.length} title="Paired devices">
      <ItemList>{shown.map(item)}</ItemList>
      {folded.length === 0 ? null : (
        <details className="mt-2">
          <summary
            className={cn("cursor-pointer select-none", META_TEXT, SECONDARY)}
          >
            {`${String(folded.length)} older, expired or revoked`}
          </summary>
          <ItemList>{folded.map(item)}</ItemList>
        </details>
      )}
      <p className={cn("mt-2", META_TEXT, SECONDARY)}>
        The Node gives no browser, system or last-seen time for a device, so
        each one reads by when it signed in.
      </p>
    </Block>
  );
};

/**
 * How a person gets in and which devices hold a way in: passkeys, the
 * browsers signed in, the devices paired with the Node, and how to pair one.
 */
export const SignInSection = ({ data }: { readonly data: AccountData }) => {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string>();
  return (
    <>
      {note === undefined ? null : <Notice live>{note}</Notice>}
      {hasParts(data, ["browserNodes", "panelPasskeys"]) ? (
        <PasskeysBlock data={data} />
      ) : null}
      {hasParts(data, ["panelSessions"]) ? (
        <BrowsersBlock
          data={data}
          onSignOutThis={() => {
            setAsking(true);
          }}
        />
      ) : null}
      {hasParts(data, ["panelPasskeys", "panelSessions"]) ? null : (
        <Notice>
          This Node does not offer passkeys or the list of signed-in browsers to
          a browser yet, so a browser signs in with a sign-in link. Use the CLI:{" "}
          <code className="code-pill">{SIGN_IN_LINE}</code>
        </Notice>
      )}
      <Devices data={data} />
      <SignOutDialog
        data={data}
        onDone={setNote}
        onOpenChange={setAsking}
        open={asking}
      />
    </>
  );
};
