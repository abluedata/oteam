import { useEffect, useState } from "react";
import { MonitorSmartphone, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { connectPhone } from "../../api/modules/remote/phone";
import {
  createKeys,
  identityStore,
  type Claim,
  type Identity,
} from "../../api/modules/remote/identity";
import {
  sameScope,
  type RemoteApi,
  type Target,
} from "../../api/modules/remote/types";
import { publicUrl } from "../../utils/publicUrl";
import { clearPrivateData } from "../../api/modules/remote/journal";
import { RemoteWorkspace } from "./RemoteWorkspace";
import styles from "./Remote.module.less";

type Session = {
  identity: string;
  targets: Target[];
  api?: RemoteApi;
  path?: string;
};

export default function PhonePage() {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [code, setCode] = useState(() =>
    window.location.hash
      .slice(1)
      .toUpperCase()
      .replace(/[^A-Z2-9]/g, "")
      .slice(0, 12),
  );
  const [status, setStatus] = useState("connecting");
  const [credentials, setCredentials] = useState<Claim | Identity>();
  const [session, setSession] = useState<Session>();
  const [retry, setRetry] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const manifest = document.querySelector<HTMLLinkElement>(
      'link[rel="manifest"]',
    );
    const original = manifest?.href;
    if (manifest) manifest.href = publicUrl("phone.webmanifest");
    if (window.location.hash)
      window.history.replaceState(
        window.history.state,
        "",
        window.location.pathname,
      );
    let current = true;
    if (
      !window.isSecureContext ||
      !window.crypto?.subtle ||
      !window.indexedDB
    ) {
      setStatus("unsupported");
    } else {
      void identityStore
        .read()
        .then((device) => {
          if (!current) return;
          if (device) setCredentials(device);
          else setStatus("pair");
        })
        .catch(() => setStatus("storage"));
    }
    return () => {
      current = false;
      if (manifest && original) manifest.href = original;
    };
  }, []);

  function erase(identity: string) {
    clearPrivateData(identity);
    setSession(undefined);
  }
  function forget() {
    if (credentials && "device_id" in credentials)
      erase("phone:" + credentials.device_id);
    setCredentials(undefined);
    setStatus("pair");
    setPaused(false);
    setCode("");
    void identityStore.clear().catch(() => setStatus("storage"));
  }

  useEffect(() => {
    if (!credentials || paused) return;
    const claiming = "keys" in credentials;
    const device = claiming ? undefined : "phone:" + credentials.device_id;
    let active = true;
    let timer: number;
    const reconnect = () => {
      if (!active || document.hidden) return;
      setSession((value) => (value ? { ...value, api: undefined } : undefined));
      setRetry((r) => r + 1);
    };
    const later = () => {
      timer = window.setTimeout(reconnect, 2000);
    };
    if (device) {
      window.addEventListener("online", reconnect);
      document.addEventListener("visibilitychange", reconnect);
    }
    const close = connectPhone(credentials, (state) => {
      if (!active) return;
      setStatus(state.type);
      if (state.type === "claimed") {
        setCode("");
        void identityStore
          .save(state.identity)
          .then(() => {
            if (active) setCredentials(state.identity);
          })
          .catch(() => {
            if (active) setStatus("storage");
          });
      } else if (state.type === "ready" && device) {
        setSession({
          identity: device,
          targets: state.targets,
          api: state.api,
          path: state.path,
        });
      } else if (state.type === "revoked") {
        if (device) erase(device);
        setCredentials(undefined);
        void identityStore.clear().catch(() => setStatus("storage"));
      } else if (state.type === "pending") {
        setSession(undefined);
        later();
      } else if (state.type === "superseded") {
        setSession(undefined);
        setPaused(true);
      } else if (state.type === "forbidden" || state.type === "snapshotError") {
        setSession(undefined);
        setPaused(true);
      } else if (device) {
        setSession((value) =>
          value ? { ...value, api: undefined } : undefined,
        );
        later();
      } else {
        setCredentials(undefined);
      }
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
      close();
    };
  }, [credentials, paused, retry]);

  async function claim() {
    setStatus("connecting");
    try {
      const keys = await createKeys();
      setCredentials({ name: name.trim(), code, keys });
    } catch {
      setStatus("storage");
    }
  }

  if (session)
    return (
      <RemoteWorkspace
        {...session}
        notice={
          session.api && session.path
            ? t("remote.path." + session.path)
            : undefined
        }
        onDenied={(target) => {
          setSession((value) =>
            value
              ? {
                  ...value,
                  targets: value.targets.filter(
                    (row) => !sameScope(row, target),
                  ),
                }
              : undefined,
          );
        }}
      />
    );
  const existing = credentials && "device_id" in credentials;
  const canPair =
    !existing &&
    ["pair", "revoked", "invalid_pairing", "offline"].includes(status);
  return (
    <main className={styles.pairPage}>
      <section>
        <div className={styles.brand}>
          <MonitorSmartphone size={25} /> Oteam
        </div>
        <h1>{t("remote.connectPhone")}</h1>
        <p role="status">{t("remote." + status)}</p>
        {existing && credentials.verification_code && (
          <strong className={styles.code}>
            {credentials.verification_code}
          </strong>
        )}
        {canPair && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void claim();
            }}
          >
            <label>
              {t("remote.invitation")}
              <input
                required
                maxLength={12}
                type="text"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                value={code}
                placeholder="ABCD2345EFGH"
                onChange={(e) =>
                  setCode(
                    e.target.value.toUpperCase().replace(/[^A-Z2-9]/g, ""),
                  )
                }
              />
            </label>
            <label>
              {t("remote.name")}
              <input
                required
                maxLength={64}
                value={name}
                placeholder={t("remote.nameHint")}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button
              className={styles.primary}
              disabled={code.length !== 12 || !name.trim()}
            >
              <ShieldCheck size={18} />
              {t("remote.request")}
            </button>
          </form>
        )}
        {paused && (
          <button className={styles.primary} onClick={() => setPaused(false)}>
            {t("remote.reconnect")}
          </button>
        )}
        {existing && <button onClick={forget}>{t("remote.forget")}</button>}
        <small>{t("remote.homeScreen")}</small>
      </section>
    </main>
  );
}
