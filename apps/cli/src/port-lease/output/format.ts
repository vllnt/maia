import type {
  PortLease,
  PortLeaseAcquireResult,
  PortLeaseListResult,
  PortLeaseReleaseResult,
  PortLeaseRenewResult,
} from "@maiaos/sdk";

import { formatRows, withNextPage } from "../../command-line/emit/index.js";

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

/** A lease as a table row: the same facts as its line, without labels. */
const leaseRow = (lease: PortLease, ports: string): string =>
  `${lease.leaseId}\t${ports}\t${lease.state}\t${ownerText(lease.owner)}\t${lease.purpose}\t${lease.revision}\t${lease.expiresAt}`;

/** `41001,41002*`: an asterisk marks a port something listens on now. */
const probedPorts = (item: PortLeaseListResult["items"][number]): string =>
  item.probes
    .map((probe) => `${String(probe.port)}${probe.inUse ? "*" : ""}`)
    .join(",");

const formatList = (result: PortLeaseListResult): string =>
  withNextPage(
    formatRows(
      result.items,
      (item) => leaseRow(item.lease, probedPorts(item)),
      {
        empty: `No active port leases in ${String(result.range.start)}-${String(result.range.end)}.`,
        headers: [
          "LEASE",
          "PORTS",
          "STATE",
          "OWNER",
          "PURPOSE",
          "REVISION",
          "EXPIRES",
        ],
      },
    ),
    result.nextCursor,
  );

export const formatPortLeaseResult = ({
  result,
}: CliPortLeaseResult): string =>
  result.method === "port.lease.list"
    ? formatList(result)
    : `${leaseLine(result.lease, result.lease.ports.join(","))}\n`;
