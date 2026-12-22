import type { RefObject } from "react";
import { Button } from "antd";
import { Link2, Paperclip } from "lucide-react";
import { useTranslation } from "react-i18next";
import { CompletionToggle } from "../../components/PromptCompletion";
import { PromptPolish } from "../../components/PromptPolish";
import { ComposerTypingEffect } from "../../components/ComposerTypingEffect";

export function GroupComposerTools({
  standalone,
  groupId,
  text,
  setText,
  sending,
  uploading,
  attachmentCount,
  fileInput,
  upload,
  onReference,
}: {
  standalone: boolean;
  groupId: string;
  text: string;
  setText: (text: string) => void;
  sending: boolean;
  uploading: boolean;
  attachmentCount: number;
  fileInput: RefObject<HTMLInputElement>;
  upload: (files: File[]) => void;
  onReference: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {!standalone && <ComposerTypingEffect />}
      <CompletionToggle />
      <PromptPolish
        scope={groupId}
        draft={text}
        disabled={Boolean(sending || uploading)}
        apply={setText}
      />
      {!standalone && (
        <Button
          type="text"
          title={t("common.upload")}
          aria-label={t("common.upload")}
          icon={<Paperclip size={16} />}
          loading={Boolean(uploading)}
          disabled={Boolean(sending || uploading) || attachmentCount >= 16}
          onClick={() => fileInput.current?.click()}
        />
      )}
      <input
        type="file"
        multiple
        hidden
        ref={fileInput}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          void upload(files);
        }}
      />
      {!standalone && (
        <Button
          type="text"
          disabled={Boolean(sending)}
          icon={<Link2 size={15} />}
          onClick={onReference}
        >
          {t("octopBot.reference")}
        </Button>
      )}
    </>
  );
}
