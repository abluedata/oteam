import { Alert, Button } from "antd";
import { useTranslation } from "react-i18next";

export default function ChatLoadAlert({
  message,
  loading,
  onRetry,
}: {
  message: string;
  loading?: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Alert
      type="error"
      showIcon
      message={message}
      action={
        <Button size="small" loading={loading} onClick={() => onRetry()}>
          {t("chat.loadRetry", "重试")}
        </Button>
      }
    />
  );
}
