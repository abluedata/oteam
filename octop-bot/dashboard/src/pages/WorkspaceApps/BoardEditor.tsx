import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Database, Radio } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Puck, type Config } from "@puckeditor/core";
import "@puckeditor/core/no-external.css";
import { blockTypes, boardHtml, readBoard, type BlockType } from "./boardSpec";
import styles from "./business.module.less";
import controls from "./viewer.module.less";

interface Props {
  html: string;
  busy: boolean;
  error: string;
  onChange: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}

export default function BoardEditor({
  html,
  busy,
  error,
  onChange,
  onClose,
  onSave,
}: Props) {
  const { t } = useTranslation();
  const board = useMemo(() => readBoard(html), [html]);
  const [invalid, setInvalid] = useState(false);
  const config = useMemo<
    Config<{ components: Record<string, { text: string }> }>
  >(
    () => ({
      root: { fields: {} },
      components: Object.fromEntries(
        blockTypes.map((type) => {
          const label = t("workspaceApps.board." + type);
          return [
            type,
            {
              label,
              fields: {
                text: {
                  label: t("workspaceApps.board.text"),
                  type: "textarea",
                },
              },
              defaultProps: { text: label },
              render: ({ text }: { text?: string }) => (
                <div className={styles.block}>
                  {type === "Heading" ? (
                    <h2>{text}</h2>
                  ) : type === "Note" ? (
                    <p>{text}</p>
                  ) : type === "Summary" ? (
                    <section className={styles.summary}>
                      <h3>{text}</h3>
                      <div>
                        {["all", "open", "late", "done"].map((key) => (
                          <span key={key}>
                            {t("workspaceApps.board." + key)}
                            <strong>—</strong>
                          </span>
                        ))}
                      </div>
                    </section>
                  ) : type === "Records" ? (
                    <section>
                      <h3>{text}</h3>
                      <div className={styles.columns}>
                        <span>{board?.label}</span>
                        <span>{t("workspaceApps.board.owner")}</span>
                        <span>{t("workspaceApps.board.due")}</span>
                      </div>
                    </section>
                  ) : (
                    <div className={styles.previewFeed}>
                      {type === "Source" ? (
                        <Database size={16} />
                      ) : (
                        <Radio size={16} />
                      )}
                      {text}
                      <ChevronRight size={14} />
                    </div>
                  )}
                </div>
              ),
            },
          ];
        }),
      ),
    }),
    [t, board?.label],
  );
  const data = useMemo(
    () => ({
      content:
        board?.blocks.map((b, i) => ({
          type: b.type,
          props: { id: b.type + "-" + i, text: b.text },
        })) ?? [],
    }),
    [board],
  );
  const dictionary = t("workspaceApps.puck", { returnObjects: true }) as Record<
    string,
    string
  >;
  return createPortal(
    <div
      className={styles.editor}
      role="dialog"
      aria-label={t("workspaceApps.board.designTitle")}
      aria-modal="true"
    >
      <div className={styles.line}>
        <strong>{t("workspaceApps.board.designTitle")}</strong>
        <div>
          <button
            disabled={busy}
            className={controls.secondary}
            onClick={onClose}
          >
            {t("workspaceApps.back")}
          </button>
          <button
            disabled={busy || !board || invalid}
            className={controls.primary}
            onClick={onSave}
          >
            {t("workspaceApps.save")}
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className={controls.error}>
          {error}
        </p>
      )}
      {invalid && <p role="alert">{t("workspaceApps.board.layoutLimit")}</p>}
      {!board ? (
        <p role="alert">{t("workspaceApps.board.invalid")}</p>
      ) : (
        <div className={styles.canvas}>
          <Puck
            headerTitle={t("workspaceApps.board.design")}
            config={config}
            data={data}
            height="100%"
            dictionary={dictionary}
            iframe={{ enabled: false }}
            overrides={{ headerActions: () => <></> }}
            onChange={(next) => {
              const blocks = next.content.map((component) => ({
                type: component.type as BlockType,
                text: String(component.props.text ?? ""),
              }));
              const value = boardHtml({ ...board, blocks });
              setInvalid(!readBoard(value));
              onChange(value);
            }}
          />
        </div>
      )}
    </div>,
    document.body,
  );
}
