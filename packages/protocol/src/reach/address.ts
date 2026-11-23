const DOTTED_QUAD =
  /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/u;
const MINIMUM_REACH_PORT = 1024;
const MAXIMUM_PORT = 65_535;

const toNumber = (octets: readonly string[]): number =>
  octets.reduce((sum, octet) => sum * 256 + Number(octet), 0);

// Private ranges as a base address and a prefix length. 100.64.0.0/10 is the
// shared address space private overlay networks use; 127.0.0.0/8 stays in the
// list so a test can bind a second loopback-range address. No option or
// setting adds a range here.
const PRIVATE_RANGES = (
  [
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["172.16.0.0", 12],
    ["192.168.0.0", 16],
  ] as const
).map(([base, prefix]) => ({
  base: toNumber(base.split(".")),
  size: 2 ** (32 - prefix),
}));

/**
 * Whether an address is a canonical dotted-quad in a private range: the
 * addresses a reach listener binds, and the peers a signed Routine trigger
 * accepts.
 */
export const isPrivateAddress = (address: string): boolean => {
  const octets = DOTTED_QUAD.exec(address)?.slice(1);
  if (octets === undefined || octets.some((octet) => Number(octet) > 255))
    return false;
  const value = toNumber(octets);
  return PRIVATE_RANGES.some(
    ({ base, size }) => value >= base && value < base + size,
  );
};

/**
 * Whether a reach bind passes the policy (D-230): one IPv4 address and one
 * explicit port. The address must be a canonical dotted-quad in a private
 * range, so the wildcard, public, link-local and multicast addresses, names and
 * IPv6 forms fail. The port must be explicit and unprivileged. No option widens
 * this list: a public bind needs its own decision.
 */
export const isReachBind = (bind: {
  readonly address: string;
  readonly port: number;
}): boolean =>
  isPrivateAddress(bind.address) &&
  Number.isInteger(bind.port) &&
  bind.port >= MINIMUM_REACH_PORT &&
  bind.port <= MAXIMUM_PORT;
