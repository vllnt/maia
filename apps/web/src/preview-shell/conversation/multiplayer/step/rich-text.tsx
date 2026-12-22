import { MentionChip } from "../../../mentions";
import type { MentionSource } from "../source";
import { segmentsOf } from "../source";

/**
 * A message's text with its mentions as chips: a link to the object, or
 * "Restricted" once the viewer has lost access. Without a source the text
 * stays plain.
 */
export const RichText = ({
  source,
  text,
}: {
  readonly source?: MentionSource;
  readonly text: string;
}) =>
  source === undefined
    ? text
    : segmentsOf(text, source.candidates).map((segment) =>
        segment.kind === "text" ? (
          <span key={segment.at}>{segment.text}</span>
        ) : (
          <MentionChip
            key={segment.at}
            target={segment.target}
            viewer={source.viewer}
          />
        ),
      );
