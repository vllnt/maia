/**
 * Where the private-network listener binds (D-230): one IPv4 address in a
 * private range and one explicit port. `isReachBind` in `@maiaos/protocol`
 * holds the policy.
 */
export type NodeApiReachBind = {
  readonly address: string;
  readonly port: number;
};
