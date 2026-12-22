/** Port leases add this one variable; a harness's own `PORT` stays untouched. */
export const MAIA_PORTS_VARIABLE = "MAIA_PORTS";

/** `{ MAIA_PORTS: "41001,41002" }` when the Session holds ports, otherwise nothing. */
export const leasedPortsEnvironment = (
  ports: readonly number[],
): Readonly<Record<string, string>> =>
  ports.length === 0 ? {} : { [MAIA_PORTS_VARIABLE]: ports.join(",") };
