import { useEffect, useRef, useState } from "react";
import { Alert, Button, Input, Radio, Skeleton } from "antd";
import { Globe2, ShieldCheck, Upload } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  networkApi,
  type NetworkDraft,
  type NetworkView,
} from "../../../api/modules/network";
import { TabPanelHeader } from "./TabPanelHeader";
import tabStyles from "./tabContent.module.less";
import styles from "./NetworkSettings.module.less";

const ns = "advancedSettings.network.";
type Notice = { type: "success" | "error"; text: string; detail?: string };

function validProxy(address: string) {
  if (
    !/^(http|socks5):\/\/(?:[a-z0-9.-]+|\[[a-f0-9:]+\]):[0-9]{1,5}\/?$/i.test(
      address,
    )
  )
    return false;
  try {
    const url = new URL(address);
    return Boolean(
      url.hostname && Number(address.match(/:(\d+)\/?$/)?.[1]) > 0,
    );
  } catch {
    return false;
  }
}

export default function NetworkSettings() {
  const { t } = useTranslation();
  const [view, setView] = useState<NetworkView>();
  const [mode, setMode] = useState<NetworkDraft["mode"]>("system");
  const [proxy, setProxy] = useState("");
  const [file, setFile] = useState<{ name: string; pem: string }>();
  const [removed, setRemoved] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState<"load" | "save" | "test" | "file" | null>(
    "load",
  );
  const [loadId, reload] = useState(0);
  const picker = useRef<HTMLInputElement>(null);

  function apply(next: NetworkView) {
    setView(next);
    setMode(next.mode);
    setProxy(next.proxy);
    setRemoved(false);
    setFile(undefined);
  }
  useEffect(() => {
    let ignore = false;
    networkApi
      .load()
      .then((result) => {
        if (!ignore) apply(result);
      })
      .catch(() => {
        if (!ignore) setView(undefined);
      })
      .finally(() => {
        if (!ignore) setBusy(null);
      });
    return () => {
      ignore = true;
    };
  }, [loadId]);

  async function choose(cert: File) {
    setBusy("file");
    setNotice(undefined);
    try {
      const pem = cert.size <= 131072 ? await cert.text() : "";
      if (
        !pem.trim() ||
        pem
          .replace(
            /-----BEGIN CERTIFICATE-----[a-zA-Z0-9+/=\s]+-----END CERTIFICATE-----/g,
            "",
          )
          .trim()
      ) {
        setNotice({ type: "error", text: t(ns + "certError") });
        return;
      }
      setRemoved(false);
      setFile({ name: cert.name, pem });
    } catch {
      setNotice({ type: "error", text: t(ns + "readError") });
    } finally {
      setBusy(null);
    }
  }

  async function submit(action: "test" | "save") {
    const address = mode === "manual" ? proxy.trim() : "";
    if (mode === "manual" && !validProxy(address)) {
      setNotice({ type: "error", text: t(ns + "invalidProxy") });
      return;
    }
    const draft: NetworkDraft = { mode, proxy: address };
    if (removed || file) draft.ca_pem = file?.pem ?? "";
    setBusy(action);
    setNotice(undefined);
    try {
      if (action === "save") {
        apply(await networkApi.save(draft));
        setNotice({ type: "success", text: t(ns + "saved") });
      } else {
        const result = await networkApi.test(draft);
        setNotice(
          result.ok
            ? {
                type: "success",
                text: t(ns + "success"),
                detail: [
                  result.effective_proxy || t(ns + "direct"),
                  result.elapsed_ms + " ms",
                ].join(" · "),
              }
            : { type: "error", text: t(ns + "errors." + result.error) },
        );
      }
    } catch {
      setNotice({
        type: "error",
        text: t(ns + (action === "test" ? "testFailed" : "saveFailed")),
      });
    } finally {
      setBusy(null);
    }
  }
  if (busy === "load") return <Skeleton active />;
  if (!view)
    return (
      <Alert
        type="error"
        message={t(ns + "loadFailed")}
        action={
          <Button
            onClick={() => {
              setBusy("load");
              reload((v) => v + 1);
            }}
          >
            {t(ns + "retry")}
          </Button>
        }
      />
    );
  const hasCert = !!file || view.has_ca;
  return (
    <section className={tabStyles.formFieldsWide}>
      <TabPanelHeader
        icon={<Globe2 size={19} />}
        title={t(ns + "title")}
        description={t(ns + "description")}
      />
      <div className={styles.route}>
        <span>{t(ns + "active")}</span>
        <code>{view.effective_proxy || t(ns + "direct")}</code>
      </div>
      <Radio.Group
        className={styles.options}
        disabled={!!busy}
        value={mode}
        onChange={(ev) => {
          setMode(ev.target.value);
          setNotice(undefined);
        }}
      >
        {(["system", "manual", "direct"] as const).map((value) => (
          <Radio key={value} value={value}>
            {t(ns + value)}
          </Radio>
        ))}
      </Radio.Group>
      {mode === "manual" ? (
        <>
          <label className={styles.label} htmlFor="network-proxy">
            {t(ns + "address")}
          </label>
          <Input
            id="network-proxy"
            placeholder="http://127.0.0.1:7890"
            autoComplete="off"
            disabled={!!busy}
            value={proxy}
            maxLength={512}
            onChange={(e) => {
              setProxy(e.target.value);
              setNotice(undefined);
            }}
          />
          <p className={styles.hint}>{t(ns + "addressHelp")}</p>
        </>
      ) : (
        <p className={styles.hint}>
          {t(ns + (mode === "direct" ? "directHint" : "systemHint"))}
        </p>
      )}
      <div className={styles.cert}>
        <div className={styles.heading}>
          <ShieldCheck size={16} />
          {t(ns + "cert")}
          <span>{t(ns + "optional")}</span>
        </div>
        <p className={styles.hint}>{t(ns + "certHelp")}</p>
        <div className={styles.actions}>
          <input
            hidden
            type="file"
            accept=".pem,.crt,.cer"
            ref={picker}
            onChange={(e) => {
              const selected = e.target.files?.[0];
              e.target.value = "";
              if (selected) void choose(selected);
            }}
          />
          <Button
            icon={<Upload size={14} aria-hidden />}
            loading={busy === "file"}
            disabled={!!busy}
            onClick={() => picker.current?.click()}
          >
            {t(ns + (hasCert && !removed ? "replace" : "upload"))}
          </Button>
          {hasCert && (
            <>
              <span className={styles.file}>
                {removed
                  ? t(ns + "removing")
                  : file?.name || "SHA-256 · " + view.ca_fingerprint}
              </span>
              <Button
                type="link"
                disabled={!!busy}
                onClick={() => {
                  if (file) setFile(undefined);
                  else setRemoved(!removed);
                  setNotice(undefined);
                }}
              >
                {t(ns + (removed ? "undo" : "remove"))}
              </Button>
            </>
          )}
        </div>
      </div>
      <div aria-live="polite">
        {notice && (
          <Alert
            showIcon
            type={notice.type}
            message={notice.text}
            description={notice.detail}
          />
        )}
      </div>
      <div className={styles.actions}>
        <Button
          disabled={!!busy}
          loading={busy === "test"}
          onClick={() => void submit("test")}
        >
          {t(ns + "test")}
        </Button>
        <Button
          type="primary"
          disabled={!!busy}
          loading={busy === "save"}
          onClick={() => void submit("save")}
        >
          {t(ns + "save")}
        </Button>
      </div>
      <p className={styles.hint}>{t(ns + "testHelp")}</p>
    </section>
  );
}
