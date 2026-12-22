import { useState } from "react";
import { Alert, Button, Modal, Spin, Tabs } from "antd";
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
      <Alert type="info" showIcon message={t("ego.scope")} />
      <Spin spinning={busy}>
        <Button onClick={refresh}>{t("ego.refresh")}</Button>
        <Tabs
          items={[
            {
              key: "grants",
              label: t("ego.grants"),
              children: <PageGrants {...props} />,
            },
            {
              key: "events",
              label: t("ego.events"),
              children: <BrowserActivity events={catalog.events} />,
            },
          ]}
        />
      </Spin>
    </Modal>
  );
}
