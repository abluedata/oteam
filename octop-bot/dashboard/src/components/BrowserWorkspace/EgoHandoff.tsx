import { useEffect, useState } from "react";
import { Alert, Button, Input, Modal, Radio, Spin } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type EgoSession,
  type EgoTarget,
} from "../../api/modules/egoBrowser";
import styles from "./EgoViewport.module.less";

export default function EgoHandoff({
  session,
  busy,
  transfer,
}: {
  session: EgoSession;
  busy: boolean;
  transfer: (target: EgoTarget, instruction: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<EgoTarget[]>();
  const [failed, setFailed] = useState(false);
  const [agent, select] = useState("");
  const [instruction, edit] = useState("");
  const target = targets?.find((item) => item.agent_id === agent);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    egoApi.targets(session.session_id, controller.signal).then(
      (choices) => {
        if (!controller.signal.aborted) setTargets(choices);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [open, session.session_id]);

  return (
    <>
      <Button
        size="small"
        disabled={busy}
        onClick={() => {
          setTargets(undefined);
          setFailed(false);
          select("");
          setOpen(true);
        }}
      >
        {t("ego.handoff")}
      </Button>
      <Modal
        open={open}
        getContainer={(document.fullscreenElement as HTMLElement) || undefined}
        title={t("ego.handoff") + " · " + session.name}
        okText={t("ego.handoffSend")}
        cancelText={t("common.cancel")}
        okButtonProps={{ disabled: busy || !target || !instruction.trim() }}
        onCancel={() => setOpen(false)}
        onOk={() => {
          if (!target || !instruction.trim() || busy) return;
          setOpen(false);
          transfer(target, instruction.trim());
        }}
      >
        {failed ? (
          <Alert type="warning" message={t("ego.failed")} />
        ) : !targets ? (
          <Spin />
        ) : !targets.length ? (
          <Alert type="info" message={t("ego.noTargets")} />
        ) : (
          <div className={styles.handoff}>
            <Alert type="info" message={t("ego.handoffHelp")} showIcon />
            <Radio.Group
              aria-label={t("ego.handoffTo")}
              value={agent}
              onChange={(event) => select(event.target.value)}
            >
              {targets.map((item) => (
                <Radio key={item.agent_id} value={item.agent_id}>
                  {item.name}
                </Radio>
              ))}
            </Radio.Group>
            <Input.TextArea
              value={instruction}
              aria-label={t("ego.nextStep")}
              placeholder={t("ego.nextStep")}
              autoSize={{ minRows: 3, maxRows: 6 }}
              onChange={(event) => edit(event.target.value)}
            />
          </div>
        )}
      </Modal>
    </>
  );
}
