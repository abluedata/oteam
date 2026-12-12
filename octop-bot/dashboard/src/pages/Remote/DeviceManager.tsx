import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";
import { Smartphone, ShieldCheck } from "lucide-react";
import {
  devicesApi,
  type Device,
  type Invitation,
} from "../../api/modules/remote/desktop";
import {
  sameScope,
  type Target,
  statusOf,
} from "../../api/modules/remote/types";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { publicUrl } from "../../utils/publicUrl";
import styles from "./Remote.module.less";

export function DeviceManager({
  targets,
  selected,
}: {
  targets: Target[];
  selected?: Target;
}) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const [choice, setChoice] = useState(selected ? [selected] : []);
  const [devices, setDevices] = useState<Device[]>([]);
  const [invitation, setInvitation] = useState<Invitation>();
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [now, setNow] = useState(() => Date.now() / 1000);
  const allowed = targets.filter((item) => item.capabilities.includes("pair"));
  const checked = allowed.filter((item) =>
    choice.some((c) => sameScope(c, item)),
  );
  const link = new URL(
    publicUrl("phone"),
    invitation?.phone_origin || window.location.href,
  );
  const reachable =
    link.protocol === "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(link.hostname);

  useEffect(() => {
    let current = true;
    let timer: number;
    async function update() {
      try {
        const result = await devicesApi.list();
        if (current) {
          setDevices(result.devices);
          setIssue((prev) => (prev === "listError" ? "" : prev));
        }
      } catch {
        if (current) setIssue("listError");
      } finally {
        if (current) timer = window.setTimeout(update, 1800);
      }
    }
    void update();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [refresh]);
  useEffect(() => {
    if (!invitation) return;
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [invitation]);

  async function perform(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setIssue("");
    try {
      await action();
      setRefresh((r) => r + 1);
    } catch (error) {
      setIssue(statusOf(error) === 403 ? "denied" : "deviceError");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.devices}>
      <section>
        <h3>
          <Smartphone size={19} />
          {t("remote.connectPhone")}
        </h3>
        {!allowed.length ? (
          <p>{t("remote.disabled")}</p>
        ) : invitation && invitation.expires_at > now ? (
          <div className={styles.invite}>
            {reachable ? (
              <QRCodeSVG
                size={164}
                marginSize={3}
                value={link.href + "#" + encodeURIComponent(invitation.code)}
              />
            ) : (
              <p>{t("remote.localOnly")}</p>
            )}
            <span>{link.href}</span>
            <strong>{invitation.code}</strong>
            <small>
              {t("remote.ttl", { n: Math.ceil(invitation.expires_at - now) })}
            </small>
            <button
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await devicesApi.cancel(invitation.pairing_id);
                  setInvitation(undefined);
                })
              }
            >
              {t("remote.cancelInvite")}
            </button>
          </div>
        ) : (
          <>
            <p>{t("remote.choose")}</p>
            <div className={styles.scope}>
              {allowed.map((item) => {
                const active = checked.includes(item);
                return (
                  <label
                    key={JSON.stringify([item.target_type, item.target_id])}
                  >
                    <input
                      type="checkbox"
                      checked={active}
                      disabled={!active && checked.length >= 64}
                      onChange={() =>
                        setChoice(
                          active
                            ? checked.filter((entry) => entry !== item)
                            : [...checked, item],
                        )
                      }
                    />
                    <span>
                      {item.title} · {t("remote.kind." + item.target_type)}
                    </span>
                  </label>
                );
              })}
            </div>
            <button
              disabled={!checked.length || busy}
              className={styles.primary}
              onClick={() =>
                void perform(async () => {
                  setNow(Date.now() / 1000);
                  setInvitation(await devicesApi.invite(checked));
                })
              }
            >
              {t("remote.invite")}
            </button>
          </>
        )}
      </section>
      <section>
        {issue && <p role="alert">{t("remote." + issue)}</p>}
        <h3>
          <ShieldCheck size={19} />
          {t("remote.myDevices")}
        </h3>
        <p>{t("remote.verify")}</p>
        {!devices.length && <small>{t("remote.noDevices")}</small>}
        {devices.map((device) => (
          <div className={styles.device} key={device.device_id}>
            <strong>
              {device.name} · {t("remote.device." + device.status)}
            </strong>
            <small>
              {device.targets
                .map(
                  (scope) =>
                    targets.find((item) => sameScope(scope, item))?.title ??
                    t("remote.unavailable"),
                )
                .join(" · ")}
            </small>
            {device.last_seen_at && (
              <small>
                {t("remote.lastSeen", {
                  time: formatServerDateTime(device.last_seen_at, timezone),
                })}
              </small>
            )}
            {device.status === "pending" && (
              <>
                <strong className={styles.code}>
                  {device.verification_code}
                </strong>
                <button
                  className={styles.primary}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      await devicesApi.approve(device);
                      setInvitation(undefined);
                    })
                  }
                >
                  {t("remote.approve")}
                </button>
              </>
            )}
            {device.status !== "revoked" && (
              <button
                className={styles.stop}
                disabled={busy}
                onClick={() =>
                  void perform(() => devicesApi.revoke(device.device_id))
                }
              >
                {t("remote.revoke")}
              </button>
            )}
          </div>
        ))}
        <small>{t("remote.revokeNote")}</small>
      </section>
    </div>
  );
}
