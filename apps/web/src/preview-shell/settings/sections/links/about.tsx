import { useShellBuild, useShellChannel } from "../../../frame";
import { aboutLines, NOT_REPORTED } from "../../../topbar";
import { Block, Field, FieldList, GapField, type WithParts } from "../..";

/**
 * The versions in play: the channel, the app a shell runs, the Node it
 * talks to and the storage under it. The Node's version comes from the
 * Settings read, its build from the page's `node.status` read.
 */
export const AboutSection = ({
  data,
}: {
  readonly data: WithParts<"node">;
}) => {
  const channel = useShellChannel();
  const build = useShellBuild();
  const lines = aboutLines(channel, {
    ...build,
    node: {
      ...build.node,
      ...(data.node.version === undefined
        ? {}
        : { version: data.node.version }),
    },
  });
  return (
    <Block title="Versions">
      <FieldList>
        {lines.map(({ label, value }) =>
          label === "Node version" && value === NOT_REPORTED ? (
            <GapField
              key={label}
              label="Node version"
              reason="This Node predates the version field, so it does not say."
            />
          ) : (
            <Field key={label} label={label}>
              {value}
            </Field>
          ),
        )}
        <Field label="Storage schema">{data.node.storage.schemaVersion}</Field>
        <GapField
          label="Protocol"
          reason="The Node does not tell a browser which protocol it speaks yet; `maia version` prints the CLI version, the protocol and the commit."
        />
      </FieldList>
    </Block>
  );
};
