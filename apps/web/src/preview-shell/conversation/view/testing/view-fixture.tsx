import { renderToStaticMarkup } from "react-dom/server";

import { PREVIEW_DATA } from "../../../testing/workspace";
import { type ConversationRef, subjectOf } from "../../lookup";
import { choiceOf } from "../../picker";

import { ConversationView, type ConversationViewProps } from "..";

export const ignore = () => {
  // The markup alone is under test: nothing happens on a press.
};

export const markup = (
  show: ConversationRef,
  extra: Partial<ConversationViewProps> = {},
  draft = "",
) => {
  const subject = subjectOf(PREVIEW_DATA, show);
  if (subject === undefined) throw new Error("The subject must exist.");
  return renderToStaticMarkup(
    <ConversationView
      choice={choiceOf(
        subject.picker,
        PREVIEW_DATA.pickerOptions,
        subject.machine,
      )}
      draft={draft}
      onChoose={ignore}
      onDraftChange={ignore}
      onSend={ignore}
      pickerOptions={PREVIEW_DATA.pickerOptions}
      subject={subject}
      {...extra}
    />,
  );
};

export const PANTRY: ConversationRef = { kind: "project", projectId: "pantry" };
