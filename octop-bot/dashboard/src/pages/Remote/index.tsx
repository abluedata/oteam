import { useEffect, useMemo, useState } from "react";
import { Drawer } from "antd";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useAgent } from "../../context/AgentContext";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import { desktopApi, devicesApi } from "../../api/modules/remote/desktop";
import {
  sameScope,
  type Target,
  statusOf,
} from "../../api/modules/remote/types";
import { DeviceManager } from "./DeviceManager";
import { RemoteWorkspace } from "./RemoteWorkspace";

export default function RemotePage() {
  const user = useCurrentUser();
  const { agents } = useAgent();
  const { t } = useTranslation();
  const [search] = useSearchParams();
  const [targets, setTargets] = useState<Target[]>([]);
  const [online, setOnline] = useState(false);
  const [notice, setNotice] = useState("");
  const [manage, setManage] = useState<{ selected?: Target }>();
  const [reload, setReload] = useState(0);
  const identity = "desktop:" + user?.id;
  const speakerNames = useMemo(() => {
    const map: Record<string, string> = {};
    if (user) {
      map[`user:${user.id}`] = user.display_name?.trim() || user.username;
    }
    for (const a of agents) {
      if (a.agent_id && a.name) {
        map[a.agent_id] = a.name;
      }
    }
    return map;
  }, [agents, user]);

  function denied(target: Target) {
    setTargets((items) => items.filter((item) => !sameScope(item, target)));
    setManage(undefined);
    setNotice("denied");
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
        speakerNames={speakerNames}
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
