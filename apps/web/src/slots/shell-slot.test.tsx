import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ShellSlot, ShellSlotsProvider } from "./shell-slot";

const Task = ({
  goalId,
  workspaceId,
}: {
  readonly goalId: string;
  readonly workspaceId: string;
}) => <p>{`${workspaceId}/${goalId}`}</p>;

const First = ({ sessionId }: { readonly sessionId: string }) => (
  <b>{`first ${sessionId}`}</b>
);
const Second = ({ sessionId }: { readonly sessionId: string }) => (
  <i>{`second ${sessionId}`}</i>
);

describe("ShellSlot", () => {
  it("renders nothing for a slot no feature fills, or outside a registry", () => {
    expect(
      renderToStaticMarkup(
        <ShellSlotsProvider registry={{}}>
          <ShellSlot id="home.widget" props={{}} />
        </ShellSlotsProvider>,
      ),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <ShellSlot id="panel.task" props={{ goalId: "g", workspaceId: "w" }} />,
      ),
    ).toBe("");
  });

  it("hands the place's props to the feature that fills the slot", () => {
    expect(
      renderToStaticMarkup(
        <ShellSlotsProvider
          registry={{ ["panel.task"]: [{ feature: "task", render: Task }] }}
        >
          <ShellSlot
            id="panel.task"
            props={{ goalId: "g1", workspaceId: "w1" }}
          />
        </ShellSlotsProvider>,
      ),
    ).toBe("<p>w1/g1</p>");
  });

  it("renders each feature of a many-occupancy slot in the registry's order", () => {
    expect(
      renderToStaticMarkup(
        <ShellSlotsProvider
          registry={{
            ["composer.chip"]: [
              { feature: "first", render: First },
              { feature: "second", render: Second },
            ],
          }}
        >
          <ShellSlot id="composer.chip" props={{ sessionId: "s1" }} />
        </ShellSlotsProvider>,
      ),
    ).toBe("<b>first s1</b><i>second s1</i>");
  });
});
