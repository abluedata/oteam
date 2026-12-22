import { Segmented } from "antd";
import { useTranslation } from "react-i18next";

export default function WorkspacePreviewMode({
  preview,
  editable = false,
  onChange,
}: {
  preview: boolean;
  editable?: boolean;
  onChange: (preview: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <Segmented
      size="small"
      value={preview ? "preview" : "source"}
      options={[
        { label: t("common.preview"), value: "preview" },
        {
          label: editable ? t("common.edit") : t("workspace.source"),
          value: "source",
        },
      ]}
      onChange={(value) => onChange(value === "preview")}
    />
  );
}
