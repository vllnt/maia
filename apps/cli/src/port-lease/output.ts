import type {
  PortLease,
  PortLeaseAcquireResult,
  PortLeaseListResult,
  PortLeaseReleaseResult,
  PortLeaseRenewResult,
} from "@maiaos/sdk";

export type PortLeaseCliResult =
  | PortLeaseAcquireResult
  | PortLeaseListResult
  | PortLeaseReleaseResult
  | PortLeaseRenewResult;

/** JSON output is the lossless SDK result; text keeps one line per lease. */
export type CliPortLeaseResult = {
  readonly command: PortLeaseCliResult["method"];
  readonly result: PortLeaseCliResult;
};

export const isPortLeaseResult = (result: {
  readonly command: string;
}): result is CliPortLeaseResult => result.command.startsWith("port.lease.");

const ownerText = (owner: PortLease["owner"]): string =>
  owner.kind === "session" ? `session:${owner.sessionId}` : "self";

const leaseLine = (lease: PortLease, ports: string): string =>
  `${lease.leaseId}\t${ports}\t${lease.state}\t${ownerText(lease.owner)}\t${lease.purpose}\trevision=${lease.revision}\texpires=${lease.expiresAt}`;

/** `41001,41002*`: an asterisk marks a port something listens on now. */
const probedPorts = (item: PortLeaseListResult["items"][number]): string =>
  item.probes
    .map((probe) => `${String(probe.port)}${probe.inUse ? "*" : ""}`)
    .join(",");

const formatList = (result: PortLeaseListResult): string => {
  const lines = result.items.map((item) =>
    leaseLine(item.lease, probedPorts(item)),
  );
  if (result.nextCursor !== undefined)
    lines.push(`next: --after ${result.nextCursor}`);
  return lines.length === 0
    ? `No active port leases in ${String(result.range.start)}-${String(result.range.end)}.\n`
    : `${lines.join("\n")}\n`;
};

export const formatPortLeaseResult = ({
  result,
}: CliPortLeaseResult): string =>
  result.method === "port.lease.list"
    ? formatList(result)
    : `${leaseLine(result.lease, result.lease.ports.join(","))}\n`;
