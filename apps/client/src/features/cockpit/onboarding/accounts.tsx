import type {
  CliDetection,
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
        {`${node?.health === "ready" ? "Connected" : "Connecting…"} · ${String(index.projects.size)} ${index.projects.size === 1 ? "Project" : "Projects"} · ${String(index.sessions.size)} ${index.sessions.size === 1 ? "Session" : "Sessions"}`}
      </Note>
    </Section>
  );
}

function SystemCli({
  account,
  detection,
}: {
  readonly account: VendorAccount;
  readonly detection: CliDetection;
}) {
  if (account.hasSystemDefault)
    return <Note>{`Uses your signed-in ${account.label}.`}</Note>;
  return (
    <View gap="$space1">
      <Note>{`To use your signed-in ${account.label}, run:`}</Note>
      <CommandLine command={account.systemDefaultCommand} />
      {detection.status === "not-on-this-node" ? (
        <Note>One-click setup is coming.</Note>
      ) : undefined}
    </View>
  );
}

function Vendor({
  account,
  detection,
}: {
  readonly account: VendorAccount;
  readonly detection: CliDetection;
}) {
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
      <SystemCli account={account} detection={detection} />
      <Note>Or sign in another account:</Note>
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
  const { accounts, cliDetection } = state;
  return (
    <Section title="Accounts">
      {accounts.status === "failed" ? (
        <Text color="$errorForeground" fontSize="$meta" role="status">
          {`Couldn’t read Connections (${accounts.error.reason}).`}
        </Text>
      ) : undefined}
      {accounts.status === "busy" || accounts.status === "idle" ? (
        <Note>Reading Connections…</Note>
      ) : undefined}
      {accounts.status === "ready"
        ? accounts.value.map((account) => (
            <Vendor
              account={account}
              detection={cliDetection}
              key={account.executor}
            />
          ))
        : undefined}
      <View alignSelf="flex-start">
        <Button onPress={onRefresh} size="compact" variant="ghost">
          Check accounts again
        </Button>
      </View>
    </Section>
  );
}
