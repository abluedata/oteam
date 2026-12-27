import { Button, Popover } from "antd";
import { QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";
import ForbiddenPage from "../../components/ForbiddenPage";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import PageShell from "../../layouts/PageShell";
import { isDesktopShell } from "../../utils/desktopBridge";
import { DeviceManager } from "../Remote/DeviceManager";
import styles from "../Remote/Remote.module.less";

const download = "https://oteam.ablue.top/android";

export default function PhoneSettings() {
  const { t } = useTranslation();
  const user = useCurrentUser();
  if (!isDesktopShell() || !user) return <ForbiddenPage />;
  return (
    <PageShell
      title={t("remote.phoneSettings")}
      subtitle={t("remote.phoneSubtitle")}
      actions={
        <Popover
          trigger="click"
          placement="bottomRight"
          content={
            <div className={styles.download}>
              <QRCodeSVG size={180} marginSize={4} value={download} />
              <a href={download} target="_blank" rel="noreferrer">
                {download}
              </a>
              <span>{t("remote.downloadOnly")}</span>
            </div>
          }
        >
          <Button icon={<QrCode size={16} />}>
            {t("remote.downloadAndroid")}
          </Button>
        </Popover>
      }
    >
      <DeviceManager key={user.id} />
    </PageShell>
  );
}
