import { useRef } from "react";
import { Button, Tooltip } from "antd";
import { ImagePlus, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LocalSessionImage } from "../../api/modules/localSessions";
import styles from "./SessionImageAttachments.module.less";

export function SessionImagePreviews({
  images,
  disabled,
  onRemove,
}: {
  images: LocalSessionImage[];
  disabled?: boolean;
  onRemove?: (index: number) => void;
}) {
  if (!images.length) return null;
  return (
    <div className={styles.previews}>
      {images.map((image, index) => (
        <div className={styles.preview} key={`${index}:${image.name}`}>
          <img
            src={`data:${image.mime_type};base64,${image.data}`}
            alt={image.name}
          />
          {onRemove && (
            <Button
              size="small"
              type="text"
              disabled={disabled}
              aria-label={image.name}
              icon={<X size={12} />}
              onClick={() => onRemove(index)}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function SessionImagePicker({
  disabled,
  onFiles,
}: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
}) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const label = t("workspaceSessions.attachImages", "添加图片");
  return (
    <>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        data-testid="session-image-input"
        disabled={disabled}
        accept="image/png,image/jpeg,image/gif,image/webp"
        onChange={(event) => {
          onFiles(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <Tooltip title={label}>
        <Button
          type="text"
          size="small"
          aria-label={label}
          icon={<ImagePlus size={16} />}
          disabled={disabled}
          onClick={() => input.current?.click()}
        />
      </Tooltip>
    </>
  );
}
