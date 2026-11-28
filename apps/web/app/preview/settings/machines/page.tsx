import type { Metadata } from "next";

import { MachinesLive } from "../../../../src/shell-data/machines";

export const metadata: Metadata = { title: "Machines" };

/** Settings › Machines: a thin route; the screen lives in src/. */
const MachinesRoute = () => <MachinesLive />;

export default MachinesRoute;
