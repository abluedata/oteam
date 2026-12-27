import { useState } from "react";
import { Tooltip } from "antd";
import { GitFork } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { LocalSessionSummary } from "../../api/modules/localSessions";
import { SessionPanorama } from "./SessionPanorama";
import { useSessionVisible } from "./sessionVisibility";
import { useLocalSessionsStream } from "./useLocalSessionsStream";

// The message directory only needs the local session stream while open.
function LivePanorama({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const { allSessions, loading, error } = useLocalSessionsStream("all");
  return (
    <SessionPanorama
      sessions={allSessions}
      localStatus={loading ? t("common.loading", "加载中…") : error}
      onClose={onClose}
    />
  );
}

export function SessionPanoramaButton({
  sessions,
  className,
}: {
  sessions?: LocalSessionSummary[];
  className?: string;
}) {
  const { t } = useTranslation();
  const visible = useSessionVisible();
  const [open, setOpen] = useState(false);
  const label = t("workspaceSessions.panorama", "会话全景");
  const close = () => setOpen(false);
  return (
    <>
      <Tooltip title={label}>
        <button
          type="button"
          className={className}
          aria-label={label}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <GitFork size={15} />
        </button>
      </Tooltip>
      {visible &&
        open &&
        (sessions ? (
          <SessionPanorama sessions={sessions} onClose={close} />
        ) : (
          <LivePanorama onClose={close} />
        ))}
    </>
  );
}
