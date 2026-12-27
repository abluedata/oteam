import { useEffect, useState } from "react";
import {
  devicesApi,
  type CloudStatus,
  type Device,
} from "../../api/modules/remote/desktop";
import type { Target } from "../../api/modules/remote/types";

export function useDeviceDirectory(
  provided: Target[] | undefined,
  pairing: boolean,
  busy: boolean,
) {
  const [devices, setDevices] = useState<Device[]>([]);
  const [cloud, setCloud] = useState<CloudStatus>();
  const [targets, setTargets] = useState<Target[]>();
  const [deviceError, setDeviceError] = useState(false);
  const [targetError, setTargetError] = useState(false);
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((r) => r + 1);
  const standalone = !provided;

  useEffect(() => {
    const wake = () => {
      if (!document.hidden) refresh();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
    };
  }, []);

  useEffect(() => {
    if (busy || document.hidden) return;
    let current = true;
    let timer: number;
    async function update() {
      if (document.hidden) return;
      const [list, status] = await Promise.allSettled([
        devicesApi.list(),
        devicesApi.cloud?.(),
      ]);
      if (!current) return;
      const latest = status.status === "fulfilled" ? status.value : undefined;
      const items = list.status === "fulfilled" ? list.value.devices : [];
      if (list.status === "fulfilled") setDevices(items);
      setCloud(latest);
      setDeviceError(
        list.status === "rejected" || status.status === "rejected",
      );
      const waiting =
        pairing ||
        (latest?.enabled && !latest.online) ||
        items.some((d) => d.status === "pending");
      timer = window.setTimeout(update, waiting ? 1800 : 10000);
    }
    void update();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [busy, pairing, revision]);

  // Task detail supplies its own live list. Settings only needs fresh summaries on
  // entry, after changing host state, on focus and on an occasional refresh.
  useEffect(() => {
    if (!standalone || document.hidden || cloud?.enabled === undefined) return;
    let current = true;
    let timer: number;
    async function update() {
      if (document.hidden) return;
      try {
        const result = await devicesApi.targets();
        if (current) {
          setTargets(result.items);
          setTargetError(false);
        }
      } catch {
        if (current) {
          setTargets([]);
          setTargetError(true);
        }
      } finally {
        if (current) timer = window.setTimeout(update, 30000);
      }
    }
    void update();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [standalone, cloud?.enabled, revision]);

  return {
    devices,
    cloud,
    setCloud,
    refresh,
    targets: provided ?? targets ?? [],
    loading: standalone && !targets && !deviceError,
    listError: deviceError || targetError,
  };
}
