import type {
  CockpitState,
  OnboardingState,
  VendorAccount,
} from "@maiaos/client-core/cockpit";
import type { NodeView } from "@maiaos/client-core/node-registry";
import { Text, View } from "@tamagui/core";
import type { ReactNode } from "react";

import { Badge, Button, Heading } from "../../../ui/atoms";

import { CommandLine } from "./command-line";
import { signInLabel } from "./labels";
import { nodeHealth } from "./node-health";

export function Section({
  children,
  title,
}: {
  readonly children: ReactNode;
  readonly title: string;
}) {
  return (
    <View
      aria-label={title}
      gap="$space3"
      paddingVertical="$space2"
      role="region"
    >
      <Heading color="$foreground" fontSize="$body" fontWeight="600" level={2}>
        {title}
      </Heading>
      {children}
    </View>
  );
}

export function Note({ children }: { readonly children: string }) {
  return (
    <Text color="$mutedForeground" fontSize="$meta">
      {children}
    </Text>
  );
}

/** What the client knows of the Node from its own exchanges; nothing invented. */
export function NodeSection({
  cockpit,
  node,
}: {
  readonly cockpit: CockpitState;
  readonly node?: NodeView;
}) {
  const { index } = cockpit;
  return (
    <Section title="This computer">
      <Note>
        {`${nodeHealth(node?.health ?? "connecting").label} · ${String(index.projects.size)} ${index.projects.size === 1 ? "Project" : "Projects"} · ${String(index.sessions.size)} ${index.sessions.size === 1 ? "Session" : "Sessions"}`}
      </Note>
    </Section>
  );
}

function SystemCli({ account }: { readonly account: VendorAccount }) {
  if (account.hasSystemDefault)
    return <Note>{`Using your ${account.label} sign-in.`}</Note>;
  return (
    <View gap="$space1">
      <Note>{`To use your signed-in ${account.label}, run:`}</Note>
      <CommandLine command={account.systemDefaultCommand} />
    </View>
  );
}

function Vendor({ account }: { readonly account: VendorAccount }) {
  const badge = signInLabel[account.signIn];
  return (
    <View gap="$space1">
      <View alignItems="center" flexDirection="row" gap="$space2">
        <Text color="$foreground" fontSize="$control" fontWeight="600">
          {account.label}
        </Text>
        <Badge tone={badge.tone}>{badge.text}</Badge>
      </View>
      {account.connections.map((connection) => (
        <Note key={connection.connectionId}>{connection.name}</Note>
      ))}
      <SystemCli account={account} />
      <Note>Use another account:</Note>
      <CommandLine command={account.loginCommand} />
    </View>
  );
}

export function AccountsSection({
  onRefresh,
  state,
}: {
  readonly onRefresh: () => void;
  readonly state: OnboardingState;
}) {
  const { accounts } = state;
  return (
    <Section title="Accounts">
      {accounts.status === "failed" ? (
        <Text color="$errorForeground" fontSize="$meta" role="status">
          Couldn’t check accounts.
        </Text>
      ) : undefined}
      {accounts.status === "busy" || accounts.status === "idle" ? (
        <Note>Checking accounts…</Note>
      ) : undefined}
      {accounts.status === "ready"
        ? accounts.value.map((account) => (
            <Vendor account={account} key={account.executor} />
          ))
        : undefined}
      <View alignSelf="flex-start">
        <Button onPress={onRefresh} variant="secondary">
          Check again
        </Button>
      </View>
    </Section>
  );
}
