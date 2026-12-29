import { Button, Input, Modal } from "antd";
import { LockKeyhole } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { PersonalExecution } from "../../../api/modules/organizationMessages";
import { PersonalExecutionOptions } from "./PersonalExecutionOptions";
import styles from "./PersonalExecutionOptions.module.less";

export function PersonalHandoffModal({
  open,
  draft,
  execution,
  authorized,
  submitting,
  canSubmit,
  onClose,
  onDraftChange,
  onExecutionChange,
  onAuthorize,
  onSubmit,
}: {
  open: boolean;
  draft: string | null;
  execution: PersonalExecution;
  authorized: boolean;
  submitting: boolean;
  canSubmit: boolean;
  onClose: () => void;
  onDraftChange: (value: string) => void;
  onExecutionChange: (value: PersonalExecution) => void;
  onAuthorize: (value: boolean) => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      title={t("chat.publishTask.handoff", "给小o 派活")}
      centered
      classNames={{
        content: styles.dialog,
        body: styles.body,
        footer: styles.footer,
      }}
      open={open}
      onCancel={onClose}
      closable={!submitting}
      maskClosable={!submitting}
      keyboard={!submitting}
      destroyOnHidden
      footer={[
        <Button
          key="delegate"
          type="primary"
          loading={submitting}
          disabled={!canSubmit}
          onClick={onSubmit}
        >
          {t("chat.publishTask.confirmHandoff", "确认派活")}
        </Button>,
      ]}
    >
      <p className={styles.privacy}>
        <LockKeyhole size={14} aria-hidden />
        {t(
          "chat.publishTask.personalHint",
          "仅自己可见。小o会在这里回报结果，也可在看板的「小o 任务」中查看。",
        )}
      </p>
      <Input.TextArea
        value={draft ?? ""}
        autoFocus
        allowClear
        disabled={submitting}
        placeholder={t("chat.publishTask.taskPrompt", "希望小o 完成什么？")}
        onChange={(event) => onDraftChange(event.target.value)}
        aria-label={t("chat.publishTask.taskPrompt", "希望小o 完成什么？")}
        rows={4}
        maxLength={4000}
        showCount
      />
      <PersonalExecutionOptions
        value={execution}
        disabled={submitting}
        authorized={authorized}
        onAuthorize={onAuthorize}
        onChange={onExecutionChange}
      />
    </Modal>
  );
}
