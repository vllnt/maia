import { H2, P } from "@vllnt/ui";

import { FoundationPipeline } from "./foundation-pipeline";

export const HomeFoundation = () => (
  <section className="flex flex-col gap-y-6">
    <H2>Foundation chain</H2>
    <P>
      Every product path is node, then versioned protocol, then @maiaos/sdk,
      then the built JSON CLI, then a real scenario. This site does not sit on
      that chain.
    </P>
    <FoundationPipeline />
  </section>
);
