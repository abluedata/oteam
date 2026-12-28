import { requestUpload } from "../request";

export type HandoffUpload = { source_id: string; task_id: string };

export interface UploadResponse {
  upload_id?: string;
  text_sha256?: string;
  path: string;
  workspace_path: string;
  filename: string;
  media_type: string;
  url: string;
  access_url: string;
}

/**
 * Upload a chat attachment into the agent workspace ``inbound/`` directory.
 */
export async function uploadFile(
  agentId: string,
  file: File,
  handoff?: HandoffUpload,
): Promise<UploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  const suffix = handoff
    ? "?" +
      new URLSearchParams({
        source_id: handoff.source_id,
        task_id: handoff.task_id,
      })
    : "";
  return requestUpload<UploadResponse>(
    `/agents/${agentId}/upload${suffix}`,
    formData,
  );
}

export const uploadImage = uploadFile;

export const uploadApi = { uploadFile, uploadImage };
