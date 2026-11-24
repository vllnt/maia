import { AIChatInput } from "@vllnt/ui";

import { REPLY_HINT, REPLY_PLACEHOLDER } from "./copy";

/**
 * Where the reply field of a Session goes: the UI package's chat input, off,
 * in a flat container with a 1px dashed border. The Sessions slice turns it
 * on. Its radius, shadow and field height are the package's, reset here
 * through classes, because the input offers no compact variant.
 */
export const Composer = () => (
  <div className="shrink-0 p-3">
    <AIChatInput
      className="rounded-md border-dashed border-composer shadow-none"
      disabled
      helperText={REPLY_HINT}
      inputLabel="Reply"
      submitLabel="Send"
      textareaProps={{
        className:
          "min-h-12 resize-none rounded-none border-0 bg-transparent p-1 font-mono text-xs shadow-none focus-visible:ring-0 focus-visible:ring-offset-0",
        placeholder: REPLY_PLACEHOLDER,
      }}
    />
  </div>
);
