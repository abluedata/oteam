import { Button, Result } from "antd";
import { ShieldOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useServerCapabilities } from "../hooks/useServerCapabilities";
import { firstAccessibleNavPath } from "../utils/permissions";

/** Full-area "no permission" placeholder used by route and tab guards. */
export default function ForbiddenPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const user = useCurrentUser();
  const caps = useServerCapabilities();
  const target = firstAccessibleNavPath(user, {
    mobileEnabled: caps.mobileEnabled,
  });
  const cleanPathname = location.pathname.replace(/\/+$/, "") || "/";
  const currentFull = `${cleanPathname}${location.search}`;
  const canNavigateBack = Boolean(target && target !== currentFull);
  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <Result
        icon={<ShieldOff size={48} strokeWidth={1.5} />}
        title={t("common.noPermission")}
        subTitle={t("common.noPermissionHint")}
        extra={
          canNavigateBack && target ? (
            <Button type="primary" onClick={() => navigate(target)}>
              {target === "/chat" ? t("common.backToChat") : t("common.backHome")}
            </Button>
          ) : null
        }
      />
    </div>
  );
}
