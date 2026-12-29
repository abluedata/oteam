import { Alert, Button, Popover } from "antd";
import { QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";
import PageShell from "../../layouts/PageShell";
import { DeviceManager } from "./DeviceManager";
import styles from "./Remote.module.less";

const ANDROID_DOWNLOAD_URL = "https://oteam.ablue.top/android";

export function PhoneSyncView({
  userId,
  title,
}: {
  userId: number;
  title: string;
}) {
  const { t } = useTranslation();
  return (
    <PageShell
      title={title}
      subtitle={t("remote.phoneSubtitle")}
      actions={
        <Popover
          trigger="click"
          placement="bottomRight"
          content={
            <div className={styles.download}>
              <QRCodeSVG
                size={180}
                marginSize={4}
                value={ANDROID_DOWNLOAD_URL}
              />
              <a href={ANDROID_DOWNLOAD_URL} target="_blank" rel="noreferrer">
                {ANDROID_DOWNLOAD_URL}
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
      <DeviceManager key={userId} />
      <Alert
        type="info"
        showIcon
        style={{ maxWidth: 1000, margin: "20px auto 0" }}
        message={t("remote.phoneSyncNotice")}
      />
    </PageShell>
  );
}
