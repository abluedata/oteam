import { Button } from "antd";
import { useTranslation } from "react-i18next";

interface Props {
  editing: boolean;
  saving: boolean;
  onEdit: () => void;
  onSave: () => void;
  onCancel?: () => void;
}

export default function WorkspaceEditActions({
  editing,
  saving,
  onEdit,
  onSave,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  if (!editing)
    return (
      <Button size="small" onClick={onEdit}>
        {t("common.edit")}
      </Button>
    );
  return (
    <>
      <Button size="small" loading={saving} onClick={onSave}>
        {t("common.save")}
      </Button>
      {onCancel && (
        <Button size="small" disabled={saving} onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      )}
    </>
  );
}
