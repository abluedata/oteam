import { Button } from "antd";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useServerCapabilities } from "../hooks/useServerCapabilities";
import { firstAccessibleNavPath } from "../utils/permissions";
import { OctopEmptyMascot } from "./EmptyState";
import styles from "./NotFoundPage.module.less";

/** Catch-all placeholder for dashboard paths that do not match any route. */
export default function NotFoundPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useCurrentUser();
  const caps = useServerCapabilities();
  const target =
    firstAccessibleNavPath(user, { mobileEnabled: caps.mobileEnabled }) ?? "/";
  return (
    <div className={styles.wrap}>
      <div className={styles.inner}>
        <OctopEmptyMascot size={140} className={styles.mascot} />
        <h1 className={styles.title}>{t("common.notFound")}</h1>
        <p className={styles.hint}>{t("common.notFoundHint")}</p>
        <Button type="primary" onClick={() => navigate(target)}>
          {target === "/chat" ? t("common.backToChat") : t("common.backHome")}
        </Button>
      </div>
    </div>
  );
}
