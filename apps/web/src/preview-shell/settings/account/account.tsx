"use client";

import { useState } from "react";

import { cn } from "@vllnt/ui";
import { LogOut } from "lucide-react";

import { NOT_CONNECTED, useAccountActions } from "./actions";
import { identityOf, pairingOfCaller, ROLE_LABEL, sessionOf } from "./identity";
import { RememberRow } from "./remember";
import { rememberDays } from "./remember-view";
import { SignOutDialog } from "./sign-out";

import { StatusChip } from "..";
import {
  ActionButton,
  ActionRow,
  Block,
  Field,
  FieldList,
  formatInstant,
  GapField,
  MEDIUM,
  META_TEXT,
  Notice,
  PRIMARY,
  relativeText,
  SECONDARY,
  shortId,
  type WithParts,
} from "..";
/** What the account pages read: who signed in, the paired devices and the Node. */
type AccountData = WithParts<"context" | "node" | "pairings">;

/** The caller at a glance: an avatar, who the Node reports and what that caller may do. */
const Identity = ({ data }: { readonly data: AccountData }) => {
  const { initial, label } = identityOf(data.context);
  const pairing = pairingOfCaller(data.context, data.pairings);
  return (
    <div className="flex items-center gap-x-3">
      <span
        aria-hidden="true"
        className={cn(
          "inline-flex size-11 shrink-0 items-center justify-center rounded-full bg-[oklch(var(--shell-bubble-bg))] text-[length:var(--shell-fs-body)]",
          MEDIUM,
          PRIMARY,
        )}
      >
        {initial}
      </span>
      <div className="min-w-0">
        <p
          className={cn(
            "text-[length:var(--shell-fs-body)] leading-[var(--shell-lh-body)]",
            MEDIUM,
            PRIMARY,
          )}
        >
          {label}
        </p>
        <p className={cn(META_TEXT, SECONDARY)}>
          {pairing === undefined
            ? "Signed in on this Node"
            : `Signed in on this Node as ${ROLE_LABEL[pairing.role].toLowerCase()}`}
        </p>
      </div>
    </div>
  );
};

const SignedIn = ({ data }: { readonly data: AccountData }) => {
  const { context, pairings } = data;
  const pairing = pairingOfCaller(context, pairings);
  return (
    <Block title="Signed in as">
      <FieldList>
        <Field label="Who">{identityOf(context).label}</Field>
        {/* The role shows once the Node reports it for this sign-in. */}
        {pairing === undefined ? null : (
          <Field label="Role">{ROLE_LABEL[pairing.role]}</Field>
        )}
        {context.deviceId === undefined ? null : (
          <Field label="Device">
            <span className="font-mono">{shortId(context.deviceId)}</span>
          </Field>
        )}
        <GapField
          label="Name and email"
          reason="The Node reports who is signed in as an actor, not a name or an email."
        />
      </FieldList>
    </Block>
  );
};

const Session = ({
  data,
  onRemember,
  onSignOut,
}: {
  readonly data: AccountData;
  readonly onRemember: (on: boolean) => void;
  readonly onSignOut: () => void;
}) => {
  const session = sessionOf(data.context, data.now);
  const started =
    session.issued === undefined
      ? undefined
      : relativeText(session.issued, data.now);
  return (
    <Block title="This browser's session">
      <FieldList>
        <Field label="Status">
          <StatusChip tone={session.state === "expired" ? "broken" : "ok"}>
            {session.state === "expired" ? "Expired" : "Signed in"}
          </StatusChip>
        </Field>
        {session.issued === undefined ? (
          <GapField
            label="Started"
            reason="The Node gave no start time for this session."
          />
        ) : (
          <Field label="Started">
            {formatInstant(session.issued)}
            {started === undefined ? null : (
              <span className={SECONDARY}> · {started}</span>
            )}
          </Field>
        )}
        {session.expires === undefined ? (
          <GapField
            label="Expires"
            reason="The Node gave no expiry for this session."
          />
        ) : (
          <Field label={session.state === "expired" ? "Expired" : "Expires"}>
            {formatInstant(session.expires)}
            {session.when === undefined ? null : (
              <span className={SECONDARY}> · {session.when}</span>
            )}
          </Field>
        )}
      </FieldList>
      <RememberRow
        days={rememberDays(data.context)}
        initial={data.remembered}
        onChange={onRemember}
      />
      <ActionRow
        detail="Ends this browser's session at the Node. Other devices stay signed in."
        title="Sign out"
      >
        <ActionButton onClick={onSignOut}>
          <LogOut aria-hidden="true" className="size-3.5" />
          Sign out…
        </ActionButton>
      </ActionRow>
    </Block>
  );
};

/**
 * The Account page: the signed-in caller, this browser's session with its
 * expiry, whether it stays signed in and the sign-out that ends it. Passkeys,
 * browsers and paired devices are in Sign-in and devices. `onRememberChange`
 * is a handler for the switch in place of the live shell's.
 */
export const AccountSection = ({
  data,
  onRememberChange,
}: {
  readonly data: AccountData;
  readonly onRememberChange?: (on: boolean) => void;
}) => {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState<string>();
  const actions = useAccountActions();
  return (
    <>
      <Identity data={data} />
      {note === undefined ? null : <Notice live>{note}</Notice>}
      <SignedIn data={data} />
      <Session
        data={data}
        onRemember={(on) => {
          const remember = onRememberChange ?? actions?.remember;
          if (remember === undefined) setNote(NOT_CONNECTED);
          else remember(on);
        }}
        onSignOut={() => {
          setAsking(true);
        }}
      />
      <SignOutDialog
        data={data}
        onDone={setNote}
        onOpenChange={setAsking}
        open={asking}
      />
    </>
  );
};
