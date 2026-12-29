import { useTranslation } from "react-i18next";
import ForbiddenPage from "../../components/ForbiddenPage";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { isDesktopShell } from "../../utils/desktopBridge";
import { PhoneSyncView } from "../Remote/PhoneSyncView";

export default function PhoneSettings() {
  const { t } = useTranslation();
  const user = useCurrentUser();
  if (!isDesktopShell() || !user) return <ForbiddenPage />;
  return <PhoneSyncView userId={user.id} title={t("remote.phoneSettings")} />;
}
