import { useTranslation } from "react-i18next";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { PhoneSyncView } from "./PhoneSyncView";

export default function RemotePage() {
  const user = useCurrentUser();
  const { t } = useTranslation();
  if (!user) return null;
  return <PhoneSyncView userId={user.id} title={t("remote.title")} />;
}
