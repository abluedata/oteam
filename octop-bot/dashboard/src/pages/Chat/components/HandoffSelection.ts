import { createContext, useContext } from "react";
import type { LinkedTaskMessage } from "../../../api/modules/organizationMessages";
import type { OpenDetail } from "./ExpertConversationCard";

export const HandoffReceipts = createContext<{
  roundNumbers?: ReadonlyMap<string, number>;
  byMessage: ReadonlyMap<string, LinkedTaskMessage>;
  openDetail: OpenDetail;
} | null>(null);

export const SelectedHandoff = createContext<string | undefined>(undefined);

export const HandoffSelection = createContext<
  ((task: string, expert: string) => void) | null
>(null);

export function useHandoffSelection() {
  return useContext(HandoffSelection);
}
