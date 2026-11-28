import { Block, Field, FieldList, GapField, type WithParts } from "..";

/** The versions in play: this web app, the Node it talks to and the storage under it. */
export const AboutSection = ({
  data,
}: {
  readonly data: WithParts<"node">;
}) => (
  <Block title="Versions">
    <FieldList>
      <Field label="This web app">Preview build</Field>
      {data.node.version === undefined ? (
        <GapField
          label="Node"
          reason="This Node predates the version field, so it does not say."
        />
      ) : (
        <Field label="Node">{data.node.version}</Field>
      )}
      <Field label="Storage schema">{data.node.storage.schemaVersion}</Field>
      <GapField
        label="Protocol"
        reason="The Node does not tell a browser which protocol it speaks yet; `maia version` prints the CLI version, the protocol and the commit."
      />
    </FieldList>
  </Block>
);
