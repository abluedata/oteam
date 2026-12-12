import { useEffect, useState } from "react";
import { Drawer } from "antd";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { desktopApi, devicesApi } from "../../api/modules/remote/desktop";
import { type Target, statusOf } from "../../api/modules/remote/types";
import { clearPrivateData } from "./useRemoteRun";
import { DeviceManager } from "./DeviceManager";
import { RemoteWorkspace } from "./RemoteWorkspace";

export default function RemotePage() {
  const user = useCurrentUser();
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const [targets, setTargets] = useState<Target[]>([]);
  const [online, setOnline] = useState(false);
  const [notice, setNotice] = useState("");
  const [manage, setManage] = useState<{ selected?: Target }>();
  const [reload, setReload] = useState(0);
  const identity = "desktop:" + user?.id;

  function denied() {
    clearPrivateData(identity);
    setTargets([]);
    setManage(undefined);
    setNotice("denied");
    setOnline(false);
    setReload((r) => r + 1);
  }

  useEffect(() => {
    if (!user) return;
    let current = true;
    let timer: number;
    async function update() {
      try {
        const { items } = await devicesApi.targets();
        if (!current) return;
        setTargets(items);
        setOnline(true);
        setNotice("");
      } catch (error) {
        if (!current) return;
        if (statusOf(error) === 403) {
          setTargets([]);
          setManage(undefined);
          clearPrivateData(identity);
        }
        setOnline(false);
        setNotice(statusOf(error) === 403 ? "denied" : "listError");
      } finally {
        if (current) timer = window.setTimeout(update, 2000);
      }
    }
    void update();
    const wake = () => {
      if (!document.hidden) setReload((r) => r + 1);
    };
    window.addEventListener("online", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [identity, user, reload]);

  return (
    <>
      <RemoteWorkspace
        targets={targets}
        identity={identity}
        api={online ? desktopApi : undefined}
        notice={notice ? t("remote." + notice) : undefined}
        onDenied={denied}
        initialTargetId={search.get("target_id") ?? undefined}
        onManage={(selected) => setManage({ selected })}
      />
      <Drawer
        title={t("remote.devices")}
        width={440}
        open={!!manage}
        onClose={() => setManage(undefined)}
      >
        {manage && (
          <DeviceManager targets={targets} selected={manage.selected} />
        )}
      </Drawer>
    </>
  );
}
