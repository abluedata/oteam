import { useRef } from "react";
import {
  localSessionsApi,
  type CreateLocalSessionRequest,
  type LocalSessionTurnAccepted,
  type LocalSessionImage,
} from "../../api/modules/localSessions";
import { uploadFile } from "../../api/modules/upload";
import { agentAttachmentAccessUrl } from "../../utils/toolMediaBlocks";
import { useSendMessage } from "../Chat/hooks/useSendMessage";

async function uploadImages(agentId: string, images: LocalSessionImage[]) {
  return Promise.all(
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
}

export function useCreateSessionWithImages() {
  const sendMessage = useSendMessage();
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
    const { agent_id: agent, thread_id: thread } = accepted.session;
    if (agent && thread) {
      pending.current = { workspace: body.workspace_id, accepted };
      const attachments = await uploadImages(agent, body.images ?? []);
      if (body.prompt.trim() || attachments.length) {
        sendMessage(
          body.prompt.trim(),
          "",
          agent,
          attachments.length ? attachments : undefined,
          thread,
          body.model?.includes("/") ? body.model : null,
        );
      }
      pending.current = null;
    }
    return accepted;
  };
}
