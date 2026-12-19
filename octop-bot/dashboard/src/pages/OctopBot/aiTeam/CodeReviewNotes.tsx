import { useRef, useState } from "react";
import { Button, Flex, Input, Typography, type InputRef } from "antd";
import { useTranslation } from "react-i18next";

export interface CodeReviewAction {
  version: number;
  submit: (text: string) => Promise<boolean>;
}

export function CodeReviewNotes({
  location,
  onSubmit,
}: {
  location: string | null;
  onSubmit: CodeReviewAction["submit"];
}) {
  const { t } = useTranslation();
  const [notes, setNotes] = useState("");
  const [sending, setSending] = useState(false);
  const input = useRef<InputRef>(null);
  const lines = location?.split("#").at(-1);
  const invalid =
    !notes.trim() ||
    notes.length > 4000 ||
    notes
      .trim()
      .split("\n")
      .some((line) => /#L\d+(-L\d+)?$/.test(line.trim()));
  const submit = async () => {
    if (sending || invalid) return;
    setSending(true);
    try {
      if (await onSubmit(notes.trim())) setNotes("");
    } finally {
      setSending(false);
    }
  };
  return (
    <Flex
      vertical
      gap={6}
      style={{ padding: "6px 12px", borderBottom: "1px solid var(--border)" }}
    >
      <Flex justify="space-between" align="center" wrap gap={4}>
        {location ? (
          <Button
            size="small"
            title={location}
            disabled={sending}
            onClick={() => {
              setNotes((prev) =>
                [prev.trimEnd(), location + " "].filter(Boolean).join("\n"),
              );
              requestAnimationFrame(
                () => input.current?.focus({ cursor: "end" }),
              );
            }}
          >
            {t("aiTeamCode.annotate", "批注 {{lines}}", { lines })}
          </Button>
        ) : (
          <Typography.Text type="secondary">
            {t("aiTeamCode.selectLines", "选中代码后可添加行批注")}
          </Typography.Text>
        )}
        {notes && (
          <Button
            size="small"
            type="primary"
            loading={sending}
            disabled={invalid || sending}
            onClick={() => void submit()}
          >
            {t("aiTeamCode.submitReview", "提交并返工")}
          </Button>
        )}
      </Flex>
      {notes && (
        <Input.TextArea
          ref={input}
          value={notes}
          aria-label={t("aiTeamCode.reviewNotes", "代码修改意见")}
          disabled={sending}
          showCount
          maxLength={4000}
          status={notes.length > 4000 ? "error" : undefined}
          rows={3}
          onChange={(event) => setNotes(event.target.value)}
        />
      )}
    </Flex>
  );
}
