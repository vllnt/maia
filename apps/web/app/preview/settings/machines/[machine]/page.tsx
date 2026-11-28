import type { Metadata } from "next";

import { MachineLive } from "../../../../../src/shell-data/machines";

export const metadata: Metadata = { title: "Machine · Machines" };

type MachineParameters = {
  readonly params: Promise<{ readonly machine: string }>;
};

/** One machine's page: a thin route; the screen lives in src/. */
const MachineRoute = async ({ params }: MachineParameters) => {
  const { machine } = await params;
  return <MachineLive id={decodeURIComponent(machine)} />;
};

export default MachineRoute;
