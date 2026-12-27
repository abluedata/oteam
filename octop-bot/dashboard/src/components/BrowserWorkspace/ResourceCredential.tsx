import { useRef, useState } from "react";
import {
  Alert,
  Button,
  Input,
  Modal,
  Popconfirm,
  Space,
  Switch,
  type InputRef,
} from "antd";
import { useTranslation } from "react-i18next";
import { egoApi, type Catalog } from "../../api/modules/egoBrowser";
import type { ManageProps } from "./PageGrants";

export default function ResourceCredential({
  agent,
  page,
  write,
  supported,
}: Pick<ManageProps, "agent" | "write"> & {
  page: Catalog["pages"][number];
  supported: boolean;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const username = useRef<InputRef>(null);
  const password = useRef<InputRef>(null);
  if (!page.autofill) return null;
  const { configured, enabled } = page.autofill;
  const save = () => {
    const value = password.current?.input?.value;
    if (!value || busy) {
      setFailed(true);
      return;
    }
    write(async () => {
      setBusy(true);
      try {
        await egoApi.saveCredential(agent, page, enabled, {
          username: username.current?.input?.value ?? "",
          password: value,
        });
        setEditing(false);
      } catch {
        setFailed(true);
      } finally {
        setBusy(false);
      }
    });
  };
  return (
    <div>
      <Space wrap size="small">
        {!supported && <span>{t("ego.manualLogin")}</span>}
        {(supported || enabled) && (
          <>
            <Switch
              size="small"
              aria-label={t("ego.autofill")}
              checked={enabled}
              disabled={!configured}
              onChange={(checked) =>
                write(() => egoApi.saveCredential(agent, page, checked))
              }
            />
            <span>{t("ego.autofill")}</span>
          </>
        )}
        {supported && (
          <Button
            type="link"
            size="small"
            onClick={() => {
              setFailed(false);
              setEditing(true);
            }}
          >
            {t(configured ? "ego.replaceCredential" : "ego.setCredential")}
          </Button>
        )}
        {configured && (
          <Popconfirm
            title={t("ego.forgetConfirm")}
            onConfirm={() => write(() => egoApi.forgetCredential(agent, page))}
          >
            <Button danger type="link" size="small">
              {t("ego.forgetCredential")}
            </Button>
          </Popconfirm>
        )}
      </Space>
      {supported && editing && (
        <Modal
          open
          title={t("ego.autofill") + " · " + page.resource}
          okText={t("ego.saveCredential")}
          onOk={save}
          confirmLoading={busy}
          onCancel={() => !busy && setEditing(false)}
        >
          <Space direction="vertical" style={{ width: "100%" }}>
            <strong style={{ overflowWrap: "anywhere" }}>{page.url}</strong>
            <Alert type="info" message={t("ego.credentialHelp")} />
            <Input
              ref={username}
              maxLength={1024}
              autoComplete="off"
              aria-label={t("ego.username")}
              placeholder={t("ego.username")}
            />
            <Input.Password
              ref={password}
              maxLength={4096}
              autoComplete="new-password"
              aria-label={t("ego.password")}
              placeholder={t("ego.password")}
            />
            {failed && (
              <Alert type="error" message={t("ego.credentialError")} />
            )}
          </Space>
        </Modal>
      )}
    </div>
  );
}
