import { useReducer, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { LocalSessionImage } from "../../api/modules/localSessions";
import { message } from "../../utils/antdMessage";
import { sessionDraftStore, type SessionDraftSnapshot } from "./NewSessionHero";

const MAX_IMAGES = 4;
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function readImage(file: File): Promise<LocalSessionImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () =>
      resolve({
        name: file.name,
        mime_type: file.type,
        data: String(reader.result).split(",", 2)[1],
      });
    reader.readAsDataURL(file);
  });
}

export function useSessionImages(
  bucket: string,
  persist: (patch: Partial<SessionDraftSnapshot>) => void,
) {
  const { t } = useTranslation();
  const images = sessionDraftStore.get(bucket)?.images ?? [];
  const busy = useRef(new Set<string>());
  const [, refreshReading] = useReducer((n: number) => n + 1, 0);
  const addFiles = async (files: File[]) => {
    if (busy.current.has(bucket) || !files.length) return;
    const previous = sessionDraftStore.get(bucket)?.images ?? [];
    if (
      previous.length + files.length > MAX_IMAGES ||
      files.some(
        (file) =>
          !TYPES.has(file.type) || file.size === 0 || file.size > MAX_BYTES,
      )
    ) {
      message.error(
        t(
          "workspaceSessions.imageLimits",
          "最多 4 张 PNG、JPEG、GIF 或 WebP 图片，每张不超过 5MB",
        ),
      );
      return;
    }
    busy.current.add(bucket);
    refreshReading();
    try {
      persist({
        images: [...previous, ...(await Promise.all(files.map(readImage)))],
      });
    } catch {
      message.error(t("upload.failed", "上传失败"));
    } finally {
      busy.current.delete(bucket);
      refreshReading();
    }
  };
  return {
    images,
    reading: busy.current.has(bucket),
    addFiles,
    clear: () => persist({ images: [] }),
    remove: (index: number) =>
      persist({ images: images.filter((_, i) => i !== index) }),
  };
}
