import { useEffect, useState } from "react";
import { Button, Input, Popconfirm, Select, Space, Typography } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  versions,
  type Shortcut,
  type Step,
  type Catalog,
} from "../../api/modules/egoBrowser";
import type { ManageProps } from "./PageGrants";
import styles from "./EgoViewport.module.less";

export function requiredSteps(resource?: string): Step[] {
  const kinds: Step["kind"][] = resource
    ? ["open", "login", "locate", "confirm", "activate", "bind"]
    : ["open"];
  return kinds.map((kind) => ({ kind, value: "" }));
}

export function emptyShortcut(
  page: Catalog["pages"][number],
  extras: Step[] = [],
): Shortcut {
  return {
    name: "",
    page_id: page.page_id,
    shortcut_id: "",
    version: 0,
    steps: [...requiredSteps(page.resource), ...extras],
  };
}

export default function ShortcutEditor({
  catalog,
  agent,
  write,
  recorded,
}: ManageProps & { recorded?: Shortcut }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(recorded);
  const [history, setHistory] = useState<Shortcut[]>([]);
  const [failed, setFailed] = useState(false);
  const id = draft?.shortcut_id;
  useEffect(() => {
    setHistory([]);
    setFailed(false);
    if (!id) return;
    let current = true;
    versions(agent, id)
      .then((rows) => {
        if (current) setHistory(rows);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [agent, id]);
  const pages = catalog.pages.filter((p) => p.access === "control");
  const page = pages.find((p) => p.page_id === draft?.page_id);
  const locked = requiredSteps(page?.resource).length;
  const update = (steps: Step[]) => draft && setDraft({ ...draft, steps });
  const move = (from: number, to: number) => {
    if (!draft || to < locked || to >= draft.steps.length) return;
    const next = draft.steps.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    update(next);
  };
  return (
    <Space direction="vertical" style={{ width: "100%" }}>
      {!recorded && (
        <>
          <Select
            style={{ width: "100%" }}
            placeholder={t("ego.edit")}
            value={id || undefined}
            options={catalog.shortcuts.map((s) => ({
              label: s.name + " · v" + s.version,
              value: s.shortcut_id,
            }))}
            onChange={(value) =>
              setDraft(catalog.shortcuts.find((s) => s.shortcut_id === value))
            }
          />
          <Select
            style={{ width: "100%" }}
            placeholder={t("ego.new")}
            value={undefined}
            options={pages.map((p) => ({ value: p.page_id, label: p.name }))}
            onChange={(value) =>
              setDraft(emptyShortcut(pages.find((p) => p.page_id === value)!))
            }
          />
        </>
      )}
      {draft && !page && (
        <Typography.Text type="warning">{t("ego.deny")}</Typography.Text>
      )}
      {draft && page && (
        <>
          <strong>
            {page.name} · {page.resource || page.url}
          </strong>
          <Input
            value={draft.name}
            placeholder={t("ego.name")}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
          {failed && t("ego.failed")}
          {history.length > 1 && (
            <Select
              style={{ width: "100%" }}
              placeholder={t("ego.restore")}
              value={undefined}
              options={history.map((v) => ({
                label: "v" + v.version + " · " + v.name,
                value: v.version,
              }))}
              onChange={(value) => {
                const old = history.find((v) => v.version === value)!;
                setDraft({ ...draft, name: old.name, steps: old.steps });
              }}
            />
          )}
          {draft.steps.map((step, i) => {
            const replace = (s: Step) =>
              update(draft.steps.map((old, j) => (i === j ? s : old)));
            return (
              <div key={i} className={styles.row}>
                {i + 1}.{" "}
                {i < locked ? (
                  t("ego.kind." + step.kind)
                ) : (
                  <>
                    <Select
                      value={step.kind}
                      options={["menu", "wait"].map((value) => ({
                        value,
                        label: t("ego.kind." + value),
                      }))}
                      onChange={(kind) => replace({ ...step, kind })}
                    />
                    <Input
                      style={{ flex: 1, minWidth: 125 }}
                      maxLength={100}
                      value={step.value}
                      placeholder={t("ego.label")}
                      onChange={(e) =>
                        replace({ ...step, value: e.target.value })
                      }
                    />
                    <Button
                      disabled={i === locked}
                      onClick={() => move(i, i - 1)}
                    >
                      ↑
                    </Button>
                    <Button
                      disabled={i === draft.steps.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      ↓
                    </Button>
                    <Button
                      danger
                      onClick={() =>
                        update(draft.steps.filter((_, j) => j !== i))
                      }
                    >
                      {t("ego.delete")}
                    </Button>
                  </>
                )}
              </div>
            );
          })}
          <Button
            onClick={() =>
              update([...draft.steps, { kind: "menu", value: "" }])
            }
          >
            + {t("ego.step")}
          </Button>
          <div className={styles.row}>
            {[false, true].map((copy) =>
              copy && !id ? null : (
                <Button
                  key={String(copy)}
                  type={copy ? "default" : "primary"}
                  disabled={
                    !draft.name.trim() ||
                    draft.steps.slice(locked).some((s) => !s.value.trim())
                  }
                  onClick={() =>
                    write(async () => {
                      await egoApi.save(
                        agent,
                        copy ? { ...draft, shortcut_id: "" } : draft,
                      );
                      setDraft(undefined);
                    })
                  }
                >
                  {t(copy ? "ego.copy" : "ego.save")}
                </Button>
              ),
            )}
            {id && (
              <Popconfirm
                title={t("ego.remove")}
                onConfirm={() =>
                  write(async () => {
                    await egoApi.remove(agent, draft);
                    setDraft(undefined);
                  })
                }
              >
                <Button danger>{t("ego.delete")}</Button>
              </Popconfirm>
            )}
          </div>
        </>
      )}
    </Space>
  );
}
