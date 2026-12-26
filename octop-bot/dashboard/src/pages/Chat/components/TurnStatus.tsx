import { Typography } from "antd";
import { useTranslation } from "react-i18next";
import type { Session } from "../hooks/sessionHelpers";

export function TurnStatus({ session }: { session: Session }) {
  const { t } = useTranslation();
  const status = session.lastTurn?.status;
  if (
    !status ||
    session.turnActive ||
    status === "done" ||
    status === "running"
  )
    return null;
  return (
    <Typography.Text
      type={status === "failed" ? "danger" : "warning"}
      style={{ flexShrink: 0, fontSize: 11 }}
    >
      {t("chat.turn." + status)}
    </Typography.Text>
  );
}
