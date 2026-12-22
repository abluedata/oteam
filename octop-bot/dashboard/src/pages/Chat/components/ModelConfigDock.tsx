import { Alert, Button } from "antd";
import { useTranslation } from "react-i18next";
import { useChatNavigate } from "../ChatRouteContext";
import styles from "../index.module.less";

export function ModelConfigDock({
  canConfigureModels,
}: {
  canConfigureModels: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useChatNavigate();
  return (
    <div className={styles.modelConfigDock}>
      <div className={styles.modelConfigDockInner}>
        <Alert
          type="info"
          showIcon
          message={t("modelConfig.promptTitle")}
          description={
            canConfigureModels
              ? t("modelConfig.promptMessage")
              : t("modelConfig.promptMessageNoPermission")
          }
          action={
            canConfigureModels ? (
              <Button
                type="primary"
                size="small"
                onClick={() => navigate("/admin/models")}
              >
                {t("modelConfig.configureButton")}
              </Button>
            ) : null
          }
        />
      </div>
    </div>
  );
}
