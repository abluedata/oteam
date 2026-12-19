import { useState } from "react";
import { Alert, Button, Modal, Spin, Tabs } from "antd";
import { useTranslation } from "react-i18next";
import type { Catalog, Shortcut } from "../../api/modules/egoBrowser";
import PageGrants from "./PageGrants";
import BrowserActivity from "./BrowserActivity";
import ShortcutEditor from "./ShortcutEditor";
export default function EgoManager({
  agent,
  catalog,
  refresh,
  close,
  recorded,
}: {
  agent: string;
  catalog: Catalog;
  refresh: () => void;
  close: (saved: boolean) => void;
  recorded?: Shortcut;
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
      if (recorded) close(true);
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
      title={t(recorded ? "ego.preview" : "ego.manage") + " · " + agent}
      width={700}
      footer={null}
      onCancel={() => close(false)}
    >
      {error && <Alert type="error" message={error} />}
      <Spin spinning={busy}>
        {recorded ? (
          <>
            <p>
              {t(
                recorded.steps.some(
                  (step) => step.kind === "wait" || step.kind === "menu",
                )
                  ? "ego.recordHint"
                  : "ego.saveHint",
              )}
            </p>
            <ShortcutEditor {...props} recorded={recorded} />
          </>
        ) : (
          <>
            <Button onClick={refresh}>{t("ego.refresh")}</Button>
            <Tabs
              items={[
                {
                  key: "grants",
                  label: t("ego.grants"),
                  children: <PageGrants {...props} />,
                },
                {
                  key: "shortcuts",
                  label: t("ego.shortcuts"),
                  children: <ShortcutEditor {...props} />,
                },
                {
                  key: "events",
                  label: t("ego.events"),
                  children: <BrowserActivity events={catalog.events} />,
                },
              ]}
            />
          </>
        )}
      </Spin>
    </Modal>
  );
}
