import { useState } from "react";
import { Alert, Button, Modal, Spin } from "antd";
import { useTranslation } from "react-i18next";
import type { Catalog } from "../../api/modules/egoBrowser";
import PageGrants from "./PageGrants";
import BrowserActivity from "./BrowserActivity";
export default function EgoManager({
  agent,
  catalog,
  refresh,
  close,
}: {
  agent: string;
  catalog: Catalog;
  refresh: () => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const write = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      refresh();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };
  const props = { agent, catalog, write };
  return (
    <Modal
      open
      title={t("ego.manage") + " · " + agent}
      width={700}
      footer={null}
      onCancel={close}
    >
      {error && <Alert type="error" message={error} />}
      {catalog.setup_issue && (
        <Alert
          type="warning"
          showIcon
          message={t("ego." + catalog.setup_issue)}
        />
      )}
      <Alert type="info" showIcon message={t("ego.scope")} />
      <details>
        <summary style={{ cursor: "pointer" }}>{t("ego.details")}</summary>
        <ul>
          {[
            "levels",
            "collaboration",
            "continuation",
            "duplicates",
            "limits",
            catalog.autofill_available ? "credentialHelp" : "manualLogin",
          ].map((key) => (
            <li key={key}>{t("ego." + key)}</li>
          ))}
        </ul>
      </details>
      <Spin spinning={busy}>
        <Button onClick={refresh}>{t("ego.refresh")}</Button>
        {catalog.coordinator ? (
          <Alert type="info" message={t("ego.coordinator")} />
        ) : (
          <>
            <h4>{t("ego.grants")}</h4>
            <PageGrants {...props} />
          </>
        )}
        <BrowserActivity events={catalog.events} />
      </Spin>
    </Modal>
  );
}
