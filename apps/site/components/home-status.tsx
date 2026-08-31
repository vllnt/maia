import { H2, H3, Link, P } from "@vllnt/ui";

import {
  blockedCandidateCommands,
  callableFoundationCommands,
} from "@/lib/content-catalog";

import { StatusBadge } from "./status-badge";

export const HomeStatus = () => (
  <section className="flex flex-col gap-y-6">
    <H2>What exists today</H2>
    <P>
      The headless node, versioned protocol, @maiaos/sdk, and JSON CLI form the
      source-implemented candidate foundation. The first list is the complete
      source-callable current evidence. The second list is blocked and is not
      enabled. Neither list is implemented under the release-gated AGENTS
      meaning.
    </P>
    <div className="flex flex-col gap-y-4">
      <H3>Callable source foundation</H3>
      <ul className="flex flex-col gap-y-3">
        {callableFoundationCommands.map((command) => (
          <li
            className="flex flex-wrap items-baseline justify-between gap-3"
            key={command.name}
          >
            <span className="font-mono text-sm">{command.name}</span>
            <StatusBadge status={command.status} />
          </li>
        ))}
      </ul>
    </div>
    <div className="flex flex-col gap-y-4">
      <H3>Blocked source candidates</H3>
      <P>
        These families exist in source. They remain blocked and are not enabled
        product behavior.
      </P>
      <ul className="flex flex-col gap-y-3">
        {blockedCandidateCommands.map((command) => (
          <li
            className="flex flex-wrap items-baseline justify-between gap-3"
            key={command.name}
          >
            <span className="font-mono text-sm">{command.name}</span>
            <StatusBadge status={command.status} />
          </li>
        ))}
      </ul>
    </div>
    <P>
      See the <Link href="/docs/node">Node</Link>,{" "}
      <Link href="/docs/protocol">Protocol</Link>,{" "}
      <Link href="/docs/sdk">SDK</Link>, and <Link href="/docs/cli">CLI</Link>{" "}
      notes for the honest split. Product names live on{" "}
      <Link href="/docs/surfaces">Product Surfaces</Link>.
    </P>
  </section>
);
