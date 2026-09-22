import { makeDirectoryView } from "@maiaos/client-core/presentation";

import { useCollection } from "./use-collection";

export const useDirectory = () => useCollection(makeDirectoryView);
