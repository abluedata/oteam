import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Image } from "antd";
import { FileText, Image as ImageIcon } from "lucide-react";
import {
  organizationMessagesApi,
  type LinkedTaskMessage,
} from "../../../api/modules/organizationMessages";
import type { ChatAttachment } from "../hooks/useChat";
import styles from "./HandoffMaterial.module.less";

const imageTypes = ["image/jpeg", "image/png", "image/webp"];

export function TransferHint({ items }: { items: ChatAttachment[] }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  const text = items.length === 1 && items[0].textHandoff;
  const images =
    items.length <= 4 &&
    items.every(
      (a) => a.kind === "image" && imageTypes.includes(a.mediaType ?? ""),
    );
  return (
    <div
      role="status"
      className={styles.transferHint}
      data-warning={(!text && !images) || undefined}
    >
      {text
        ? t("handoffPane.supportedText")
        : images
        ? t("handoffPane.supportedImages")
        : t("handoffPane.unsupported")}
    </div>
  );
}

function readText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob, "UTF-8");
  });
}

function Preview({ item, index }: { item: LinkedTaskMessage; index: number }) {
  const { t } = useTranslation();
  const [body, setBody] = useState<string | null>();
  const text = !!item.text_filename;
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    void organizationMessagesApi
      .material(item.source_id, item.group_id, index, controller.signal)
      .then(async (blob) => {
        if (controller.signal.aborted) return;
        if (text && blob.type.startsWith("text/plain")) {
          const value = await readText(blob);
          if (!controller.signal.aborted) setBody(value);
        } else if (!text && imageTypes.includes(blob.type)) {
          url = URL.createObjectURL(blob);
          setBody(url);
        } else setBody(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setBody(null);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [item.source_id, item.group_id, index, text]);
  if (body === undefined)
    return <span role="status">{t("handoffPane.loadingPreview")}</span>;
  if (body === null)
    return <span role="alert">{t("handoffPane.previewFailed")}</span>;
  return text ? (
    <pre>{body}</pre>
  ) : (
    <Image
      src={body}
      alt={t("handoffPane.imgLabel", "附图") + " " + (index + 1)}
      width="100%"
    />
  );
}

export function HandoffMaterial({ item }: { item: LinkedTaskMessage }) {
  const { t } = useTranslation();
  const [selected, select] = useState<number>();
  if (item.revoked || (!item.text_filename && !item.image_count)) return null;
  const size = item.text_filename ? 1 : Math.min(item.image_count || 0, 4);
  return (
    <div className={styles.materials}>
      {Array.from({ length: size }, (_, index) => {
        const open = selected === index;
        return (
          <button
            key={index}
            type="button"
            aria-expanded={open}
            onClick={() => select(open ? undefined : index)}
          >
            {item.text_filename ? (
              <FileText size={14} />
            ) : (
              <ImageIcon size={14} />
            )}
            {item.text_filename ||
              (open
                ? t("handoffPane.closeImage", "收起附图")
                : t("handoffPane.openImage", "查看附图")) +
                " " +
                (index + 1)}
          </button>
        );
      })}
      {selected !== undefined && selected < size && (
        <Preview key={selected} item={item} index={selected} />
      )}
    </div>
  );
}
