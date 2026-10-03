import type { AppRoute } from "@maiaos/client-core/navigation";
import type { ReactNode } from "react";

import { ListTemplate } from "../../shell";
import { CockpitPage } from "../frame";
import { gateFor } from "../lists";
import { OnboardingPanel } from "../onboarding";
import { useCockpitContext, usePageKeys } from "../provider";

const START: AppRoute = { name: "start" };
const NO_IDS: readonly string[] = [];

/** The steps beside this computer and the first Session, as Workspace lays out its lists. */
const startLayout = (steps: ReactNode, summary: ReactNode) => (
  <ListTemplate aside={summary} balanced>
    {steps}
  </ListTemplate>
);

/** Get started: Node, accounts, existing sessions and the first Session. */
export function StartBody({ route = START }: { readonly route?: AppRoute }) {
  const { dispatch, nodes, onboarding, state } = useCockpitContext();
  usePageKeys({ ids: NO_IDS, route });
  if (state === undefined || onboarding === undefined) return null;
  const [node] = nodes;
  return (
    <OnboardingPanel
      cockpit={state}
      controls={onboarding}
      layout={startLayout}
      {...(node === undefined ? {} : { node })}
      onNewSession={() => {
        dispatch({ overlay: { kind: "new" }, type: "overlay" });
      }}
    />
  );
}

/** `/start`: Get started, reachable at any time. */
export function StartPage() {
  const context = useCockpitContext();
  return (
    <CockpitPage route={START} title="Get started">
      {gateFor(context) ?? <StartBody />}
    </CockpitPage>
  );
}
