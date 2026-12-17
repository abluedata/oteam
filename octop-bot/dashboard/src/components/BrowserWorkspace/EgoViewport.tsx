import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Checkbox, Select, Spin, Tag } from "antd";
import { useTranslation } from "react-i18next";
import {
  egoApi,
  type Catalog,
  type Control,
  type Step,
  type EgoSession,
} from "../../api/modules/egoBrowser";
import type { EgoBrowser } from "../../hooks/useEgoBrowser";
import { LoginWindow } from "./LoginWindow";
import EgoScreen from "./EgoScreen";
import EgoManager from "./EgoManager";
import { emptyShortcut } from "./ShortcutEditor";
import styles from "./EgoViewport.module.less";

export function useCatalog(agent: string) {
  const [catalog, set] = useState<Catalog>();
  const [error, setError] = useState("");
  const [count, bump] = useState(0);
  useEffect(() => {
    if (!agent) return;
    let active = true;
    egoApi
      .catalog(agent)
      .then((c) => {
        if (active) {
          set(c);
          setError("");
        }
      })
      .catch((e) => {
        if (active) {
          set(undefined);
          setError(String(e));
        }
      });
    return () => {
      active = false;
    };
  }, [agent, count]);
  return { catalog, error, refresh: () => bump((n) => n + 1) };
}

// Keep only unlabelled action kinds while switching between dock and workbench.
const drafts = new Map<string, Step[]>();

export default function EgoViewport({
  browser,
  expanded = false,
}: {
  browser: EgoBrowser;
  expanded?: boolean;
}) {
  const { agent, thread, session: s, available, refresh } = browser;
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { catalog, error, refresh: reload } = useCatalog(agent);
  const [manager, setManager] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [issue, setIssue] = useState("");
  const [recording, record] = useState(false);
  const draftId = JSON.stringify([browser.scope, s?.session_id]);
  const [steps, update] = useState<Step[]>(() => drafts.get(draftId) ?? []);
  const [suggestion, suggest] = useState<Step[]>();
  const [preview, show] = useState(false);
  const [fullscreen, expand] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const page = catalog?.pages.find((p) => p.page_id === s?.page_id);
  const active = s && s.state !== "ended";
  useEffect(() => {
    record(false);
    update(drafts.get(draftId) ?? []);
    show(false);
  }, [draftId]);
  useEffect(() => {
    const change = () => expand(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", change);
    return () => document.removeEventListener("fullscreenchange", change);
  }, []);
  async function run(fn: () => Promise<EgoSession>, capture?: Step["kind"]) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue("");
    try {
      const result = await fn();
      if (result.error && result.state !== "login") setIssue(result.error);
      else if (result.state === "ended") drafts.delete(draftId);
      else if (recording && capture && result.session_id === s?.session_id) {
        const next = [...steps, { kind: capture, value: "" }];
        drafts.set(draftId, next);
        if (drafts.size > 8) drafts.delete(drafts.keys().next().value!);
        update(next);
      }
    } catch (err) {
      setIssue(String(err));
    } finally {
      lock.current = false;
      setBusy(false);
      refresh();
    }
  }
  const control = (action: Control) =>
    s && void run(() => egoApi.control(s, action));
  const choices =
    catalog?.shortcuts.filter((item) =>
      catalog.pages.some(
        (p) => p.page_id === item.page_id && p.access === "control",
      ),
    ) ?? [];
  return (
    <div ref={root} className={styles.panel}>
      <div className={styles.row}>
        <strong>ego-lite</strong>
        <Button
          size="small"
          onClick={() => {
            refresh();
            reload();
          }}
        >
          {t("ego.refresh")}
        </Button>
        {document.fullscreenEnabled && (
          <Button
            size="small"
            onClick={() =>
              void (
                fullscreen
                  ? document.exitFullscreen()
                  : root.current?.requestFullscreen()
              )?.catch((e) => setIssue(String(e)))
            }
          >
            {t(fullscreen ? "ego.shrink" : "ego.full")}
          </Button>
        )}
        {expanded ? (
          <Button
            disabled={!catalog}
            onClick={() => {
              reload();
              setManager(true);
            }}
          >
            {t("ego.manage")}
          </Button>
        ) : active ? (
          <Button
            size="small"
            onClick={() =>
              navigate(
                "/workbench/browser?" +
                  new URLSearchParams({ engine: "ego-lite", agent, thread }),
              )
            }
          >
            {t("ego.expand")}
          </Button>
        ) : null}
      </div>
      {(error || issue || (s?.state !== "login" && s?.error)) && (
        <Alert type="warning" message={issue || error || s?.error} />
      )}
      {available === undefined ? (
        <Spin />
      ) : !available ? (
        <Alert
          type="warning"
          message={t(
            browser.denied
              ? "ego.deny"
              : browser.failed
              ? "ego.failed"
              : "ego.offline",
          )}
        />
      ) : !active ? (
        <>
          {s && <Tag>{t("ego.state.ended")}</Tag>}
          {catalog && !choices.length && (
            <Alert type="info" message={t("ego.noShortcut")} />
          )}
          {choices.map((item) => (
            <Button
              key={item.shortcut_id}
              disabled={busy}
              onClick={() =>
                void run(() =>
                  egoApi.start(agent, thread, item.page_id, item.shortcut_id),
                )
              }
            >
              {item.name}
            </Button>
          ))}
          {catalog && (
            <Select<string>
              placeholder={t("ego.open")}
              disabled={busy}
              value={undefined}
              options={catalog.pages
                .filter((p) => p.access === "control" && !p.resource)
                .map((p) => ({ value: p.page_id, label: p.name }))}
              onChange={(value) =>
                void run(() => egoApi.start(agent, thread, value))
              }
            />
          )}
        </>
      ) : (
        <>
          <div className={styles.row}>
            <strong>{s.name}</strong>
            <Tag color="blue">{t("ego.state." + s.state)}</Tag>
            {s.access === "view" ? (
              <Tag>{t("ego.view")}</Tag>
            ) : (
              <>
                {s.state === "ready" && (
                  <Button disabled={busy} onClick={() => control("take")}>
                    {t("ego.take")}
                  </Button>
                )}
                {["login", "manual"].includes(s.state) && (
                  <Button disabled={busy} onClick={() => control("release")}>
                    {t(s.state === "login" ? "ego.logged" : "ego.release")}
                  </Button>
                )}
                <Button disabled={busy} onClick={() => control("keep")}>
                  {t("ego.keep")}
                </Button>
                <Button danger disabled={busy} onClick={() => control("end")}>
                  {t("ego.end")}
                </Button>
              </>
            )}
          </div>
          {s.state === "login" && s.access === "control" && (
            <LoginWindow
              busy={busy}
              redirected={s.error === "untrusted_page"}
              move={(bounds) =>
                void run(async () => {
                  try {
                    return await egoApi.dockLogin(s, bounds);
                  } catch {
                    throw new Error(t("ego.loginPlacementFailed"));
                  }
                })
              }
            />
          )}
          {s.next_step && (
            <div className={styles.row}>
              <span>{s.next_step}</span>
              {s.state === "manual" &&
                s.access === "control" &&
                s.step_kind === "menu" && (
                  <Button disabled={busy} onClick={() => control("advance")}>
                    {t("ego.advance")}
                  </Button>
                )}
            </div>
          )}
          {s.state === "confirm" && (
            <Alert
              type="warning"
              message={t("ego.check")}
              description={
                <>
                  <p>
                    {s.name} · {s.resource || page?.resource}
                  </p>
                  {s.access === "control" && (
                    <div className={styles.row}>
                      <Button
                        disabled={busy || !s.resource}
                        type="primary"
                        onClick={() => control("confirm")}
                      >
                        {t("ego.confirm")}
                      </Button>
                      <Button disabled={busy} onClick={() => control("cancel")}>
                        {t("ego.cancel")}
                      </Button>
                    </div>
                  )}
                </>
              }
            />
          )}
          {["ready", "manual"].includes(s.state) && (
            <>
              {s.access === "control" && (
                <div className={styles.row}>
                  {s.state === "ready" && (
                    <Checkbox
                      disabled={busy}
                      checked={!!s.allow_vision}
                      onChange={(e) =>
                        void run(() => egoApi.vision(s, e.target.checked))
                      }
                    >
                      {t("ego.vision")}
                    </Checkbox>
                  )}
                  {s.state === "manual" && page && (
                    <Button disabled={busy} onClick={() => record(!recording)}>
                      {t(recording ? "ego.pause" : "ego.record")}
                    </Button>
                  )}
                  {page?.access === "control" && s.review_steps != null && (
                    <Button
                      type="primary"
                      disabled={busy}
                      onClick={() => {
                        record(false);
                        suggest(
                          Array.from({ length: s.review_steps ?? 0 }, () => ({
                            kind: "menu" as const,
                            value: "",
                          })),
                        );
                        show(true);
                      }}
                    >
                      {t("ego.reviewAI")} ({s.review_steps})
                    </Button>
                  )}
                  {page?.access === "control" && (
                    <Button
                      disabled={busy}
                      onClick={() => {
                        record(false);
                        suggest(undefined);
                        show(true);
                      }}
                    >
                      {steps.length
                        ? t("ego.preview") + " (" + steps.length + ")"
                        : t("ego.saveConversation")}
                    </Button>
                  )}
                </div>
              )}
              <EgoScreen
                key={JSON.stringify([
                  s.session_id,
                  s.control_epoch,
                  s.page_revision,
                  s.state,
                  s.access,
                ])}
                session={s}
                busy={busy}
                send={(frame, input) =>
                  void run(
                    () => egoApi.input(s, frame, input),
                    input.op === "click" ? "menu" : "wait",
                  )
                }
              />
            </>
          )}
        </>
      )}
      {catalog && (manager || (preview && page)) && (
        <EgoManager
          agent={agent}
          catalog={catalog}
          recorded={
            preview && page
              ? emptyShortcut(page, suggestion ?? steps)
              : undefined
          }
          refresh={reload}
          close={(saved) => {
            if (saved && !suggestion) {
              drafts.delete(draftId);
              update([]);
            }
            setManager(false);
            show(false);
          }}
        />
      )}
    </div>
  );
}
