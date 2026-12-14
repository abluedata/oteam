import { useRef } from "react";
import {
  localSessionsApi,
  type CreateLocalSessionRequest,
  type LocalSessionTurnAccepted,
  type LocalSessionImage,
} from "../../api/modules/localSessions";
import { uploadFile } from "../../api/modules/upload";
import { agentAttachmentAccessUrl } from "../../utils/toolMediaBlocks";
import {
  setPendingPrefillAttachments,
  setPendingPrefillText,
} from "../Chat/hooks/chatStore";

export async function prepareOteamImageDraft(
  agentId: string,
  text: string,
  images: LocalSessionImage[],
) {
  const attachments = await Promise.all(
    images.map(async (image) => {
      const bytes = Uint8Array.from(atob(image.data), (char) =>
        char.charCodeAt(0),
      );
      const uploaded = await uploadFile(
        agentId,
        new File([bytes], image.name, { type: image.mime_type }),
      );
      const path = uploaded.path || uploaded.workspace_path;
      return {
        filename: uploaded.filename,
        mediaType: uploaded.media_type,
        workspacePath: path,
        kind: "image" as const,
        url:
          uploaded.access_url ||
          uploaded.url ||
          agentAttachmentAccessUrl(agentId, path, uploaded.media_type),
      };
    }),
  );
  setPendingPrefillText(text);
  setPendingPrefillAttachments(attachments);
}

export function useCreateSessionWithImages() {
  const pending = useRef<{
    workspace: string;
    accepted: LocalSessionTurnAccepted;
  } | null>(null);
  return async (body: CreateLocalSessionRequest) => {
    if (body.provider !== "oteam") return localSessionsApi.create(body);
    const previous =
      pending.current?.workspace === body.workspace_id
        ? pending.current.accepted
        : null;
    const accepted =
      previous ??
      (await localSessionsApi.create({ ...body, images: undefined }));
    if (accepted.session.agent_id) {
      pending.current = { workspace: body.workspace_id, accepted };
      await prepareOteamImageDraft(
        accepted.session.agent_id,
        body.prompt,
        body.images ?? [],
      );
      pending.current = null;
    }
    return accepted;
  };
}
