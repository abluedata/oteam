import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { useTranslation } from "react-i18next";
import { RefreshCw, Smartphone, ShieldCheck } from "lucide-react";
import { devicesApi, type Invitation } from "../../api/modules/remote/desktop";
import {
  sameScope,
  type Target,
  statusOf,
} from "../../api/modules/remote/types";
import { useServerTimezone } from "../../hooks/useServerTimezone";
import { formatServerDateTime } from "../../utils/formatMessageTime";
import { publicUrl } from "../../utils/publicUrl";
import { PhoneScope, PhoneSelection } from "./PhoneScope";
import { useDeviceDirectory } from "./useDeviceDirectory";
import styles from "./Remote.module.less";

type ActiveInvite = Invitation & { scopes: Target[] };

export function DeviceManager({
  targets: supplied,
  selected,
}: {
  targets?: Target[];
  selected?: Target;
}) {
  const { t } = useTranslation();
  const timezone = useServerTimezone();
  const [limited, setLimited] = useState(false);
  const [choice, setChoice] = useState(selected ? [selected] : []);
  const [invitation, setInvitation] = useState<ActiveInvite>();
  const [issue, setIssue] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmId, setConfirmId] = useState("");
  const [now, setNow] = useState(() => Date.now() / 1000);
  const { devices, cloud, setCloud, refresh, targets, loading, listError } =
    useDeviceDirectory(supplied, !!invitation, busy);
  const allowed = targets.filter((item) => item.capabilities.includes("pair"));
  const checked = limited
    ? allowed.filter((item) => choice.some((c) => sameScope(c, item)))
    : [
        {
          target_type: "account" as const,
          target_id: "self",
          title: t("remote.allContent"),
          capabilities: [],
          status: "ready",
        },
      ];
  const off = cloud?.available && !cloud.enabled;
  const connecting = cloud?.enabled && !cloud.online;
  const link = new URL(
    invitation?.phone_route ? "/phone" : publicUrl("phone"),
    invitation?.phone_origin || window.location.href,
  );
  const inviteUrl = invitation
    ? link.href +
      "#" +
      encodeURIComponent(invitation.code) +
      (invitation.phone_route ? "." + invitation.phone_route : "")
    : "";
  const reachable =
    link.protocol === "https:" &&
    !["localhost", "127.0.0.1", "[::1]"].includes(link.hostname);

  // Two open windows can invite different phones. Only retire our own QR.
  const claimed =
    !!invitation?.device_id &&
    devices.some((device) => device.device_id === invitation.device_id);
  useEffect(() => {
    if (!invitation) return;
    if (claimed || off || invitation.expires_at <= now) {
      setInvitation(undefined);
      setChoice([]);
      return;
    }
    const timer = window.setTimeout(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearTimeout(timer);
  }, [invitation, claimed, off, now]);

  async function perform(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setIssue("");
    try {
      await action();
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
        {(cloud?.available || cloud?.enabled) && (
          <div className={styles.host} data-online={cloud.online}>
            {cloud.available && (
              <label>
                <input
                  type="checkbox"
                  checked={cloud.enabled}
                  disabled={busy}
                  onChange={(e) => {
                    const next = e.target.checked;
                    void perform(async () => {
                      setCloud(await devicesApi.cloud(next));
                      if (!next) {
                        setChoice([]);
                        setInvitation(undefined);
                        if (invitation)
                          await devicesApi.cancel(invitation.pairing_id);
                      }
                    });
                  }}
                />
                {t("remote.cloudToggle")}
              </label>
            )}
            <p role="status">
              {t(
                !cloud.enabled
                  ? "remote.cloudHint"
                  : cloud.online
                  ? "remote.cloudOnline"
                  : "remote.cloudConnecting",
              )}
            </p>
            {cloud.enabled && cloud.available && (
              <small>{t("remote.offNote")}</small>
            )}
          </div>
        )}
        {off ? (
          <ol className={styles.phoneSteps}>
            <li>{t("remote.stepScope")}</li>
            <li>{t("remote.stepScan")}</li>
            <li>{t("remote.stepVerify")}</li>
          </ol>
        ) : invitation && !claimed && invitation.expires_at > now ? (
          <div className={styles.invite}>
            {invitation.scopes[0]?.target_type === "account" ? (
              <p>{t("remote.allContent")}</p>
            ) : (
              <PhoneSelection scopes={invitation.scopes} targets={targets} />
            )}
            {reachable ? (
              <QRCodeSVG
                size={216}
                marginSize={4}
                value={inviteUrl}
                title={t("remote.stepScan")}
              />
            ) : (
              <p>{t("remote.localOnly")}</p>
            )}
            <span>{link.href}</span>
            {invitation.phone_route ? (
              <button
                type="button"
                disabled={busy || connecting}
                onClick={() =>
                  void perform(async () => {
                    await navigator.clipboard.writeText(inviteUrl);
                    setCopied(true);
                  })
                }
              >
                {t(copied ? "remote.linkCopied" : "remote.cloudCopy")}
              </button>
            ) : (
              <strong>{invitation.code}</strong>
            )}
            <small>
              {t("remote.ttl", { n: Math.ceil(invitation.expires_at - now) })}
            </small>
            <button
              type="button"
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
        ) : loading ? (
          <p>{t("common.loading")}</p>
        ) : cloud && !cloud.enabled && !cloud.available && !allowed.length ? (
          <p>{t("remote.askAdmin")}</p>
        ) : (
          <>
            {!limited && <p>{t("remote.allContent")}</p>}
            {allowed.length > 0 && (
              <label>
                <input
                  type="checkbox"
                  checked={limited}
                  disabled={busy}
                  onChange={(e) => setLimited(e.target.checked)}
                />
                {t("remote.limitPhone")}
              </label>
            )}
            {limited && (
              <PhoneScope
                allowed={allowed}
                checked={checked}
                onChange={setChoice}
                busy={busy}
              />
            )}
            <button
              type="button"
              disabled={!checked.length || busy || connecting || listError}
              className={styles.primary}
              onClick={() =>
                void perform(async () => {
                  const issued = await devicesApi.invite(checked);
                  setNow(Date.now() / 1000);
                  setCopied(false);
                  setInvitation({ ...issued, scopes: checked });
                })
              }
            >
              {t("remote.invite")}
            </button>
          </>
        )}
      </section>
      <section>
        <div className={styles.deviceHeading}>
          <h3>
            <ShieldCheck size={19} />
            {t("remote.myDevices")}
          </h3>
          <button
            type="button"
            disabled={busy}
            onClick={refresh}
            title={t("remote.refreshDevices")}
            aria-label={t("remote.refreshDevices")}
          >
            <RefreshCw size={15} />
          </button>
        </div>
        {(issue || listError) && (
          <p role="alert">{t("remote." + (issue || "listError"))}</p>
        )}
        {devices.some((device) => device.status === "pending") && (
          <p>{t("remote.verify")}</p>
        )}
        {!devices.length && !listError && (
          <div className={styles.emptyDevices}>
            <ShieldCheck size={28} />
            <strong>{t("remote.noDevices")}</strong>
            <small>{t("remote.firstPair")}</small>
          </div>
        )}
        {devices.map((device) => (
          <div
            className={styles.device}
            key={device.device_id}
            data-status={device.status}
          >
            <strong>
              {device.name} · {t("remote.device." + device.status)}
            </strong>
            {device.targets[0]?.target_type === "account" ? (
              <p>{t("remote.allContent")}</p>
            ) : (
              <PhoneSelection scopes={device.targets} targets={targets} />
            )}
            {!!device.last_seen_at && (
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
                  type="button"
                  className={styles.primary}
                  disabled={
                    busy ||
                    off ||
                    connecting ||
                    listError ||
                    !device.targets.every(
                      (scope) =>
                        scope.target_type === "account" ||
                        allowed.some((item) => sameScope(scope, item)),
                    )
                  }
                  onClick={() => void perform(() => devicesApi.approve(device))}
                >
                  {t("remote.approve")}
                </button>
              </>
            )}
            {device.status !== "revoked" &&
              (confirmId === device.device_id ? (
                <>
                  <p>{t("remote.revokeNote")}</p>
                  <div className={styles.selection}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmId("")}
                    >
                      {t("common.cancel")}
                    </button>
                    <button
                      type="button"
                      className={styles.stop}
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await devicesApi.revoke(device.device_id);
                          setConfirmId("");
                        })
                      }
                    >
                      {t("remote.confirmRevoke")}
                    </button>
                  </div>
                </>
              ) : (
                <button
                  type="button"
                  className={styles.stop}
                  disabled={busy}
                  onClick={() => setConfirmId(device.device_id)}
                >
                  {t("remote.revoke")}
                </button>
              ))}
          </div>
        ))}
      </section>
    </div>
  );
}
