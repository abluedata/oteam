import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { LocalSessionImage } from "../../api/modules/localSessions";
import { message } from "../../utils/antdMessage";
import { sessionDraftStore } from "./NewSessionHero";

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

export function useSessionImages(bucket: string) {
  const { t } = useTranslation();
  const [images, setImages] = useState<LocalSessionImage[]>(
    () => sessionDraftStore.get(bucket)?.images ?? [],
  );
  const [reading, setReading] = useState(false);
  const current = useRef(bucket);
  current.current = bucket;
  const busy = useRef(false);
  useEffect(() => {
    setImages(sessionDraftStore.get(bucket)?.images ?? []);
  }, [bucket]);

  const replace = (next: LocalSessionImage[]) => {
    const previous = sessionDraftStore.get(bucket) ?? { draft: "" };
    sessionDraftStore.set(bucket, { ...previous, images: next });
    if (current.current === bucket) setImages(next);
  };
  const addFiles = async (files: File[]) => {
    if (busy.current || !files.length) return;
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
    busy.current = true;
    setReading(true);
    try {
      replace([...previous, ...(await Promise.all(files.map(readImage)))]);
    } catch {
      message.error(t("upload.failed", "上传失败"));
    } finally {
      busy.current = false;
      setReading(false);
    }
  };
  return {
    images,
    reading,
    addFiles,
    clear: () => replace([]),
    remove: (index: number) => replace(images.filter((_, i) => i !== index)),
  };
}
