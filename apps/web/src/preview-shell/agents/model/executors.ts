import type { PickerExecutor, PreviewData } from "../..";

/** The executors the create form and the settings offer: the picker's, as the Node lists them. */
export const agentExecutorsOf = (
  data: PreviewData,
): readonly PickerExecutor[] => data.pickerOptions?.executors ?? [];
