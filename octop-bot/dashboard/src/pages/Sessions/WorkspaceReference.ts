import { createContext, type Ref } from "react";

export type AddReference = (workspaceId: string, path: string) => boolean;

export const WorkspaceReference = createContext<Ref<AddReference>>(null);
