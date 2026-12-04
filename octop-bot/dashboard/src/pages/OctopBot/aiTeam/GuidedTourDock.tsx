import { useEffect, useRef } from "react";
import { Button, Modal, Tooltip } from "antd";
import {
  Compass,
  LocateFixed,
  Minus,
  MousePointerClick,
  Plus,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { TOUR_STEPS, type TourStepDef } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

export interface GuidedTourDockProps {
  steps?: readonly TourStepDef[];
  canTeamTasks?: boolean;
  canTeamExp?: boolean;
  tourActive: boolean;
  tourMinimized: boolean;
  tourStepIdx: number;
  tourCompletedIds: string[];
  tourWelcomeOpen: boolean;
  tourFinishOpen: boolean;
  occluded?: boolean;
  needsTaskFirst?: boolean;
  hasSavedProgress?: boolean;
  onSetMinimized: (next: boolean) => void;
  onSetActive: (next: boolean) => void;
  onSetWelcomeOpen: (next: boolean) => void;
  onSetFinishOpen: (next: boolean) => void;
  onStartTour: () => void;
  onResumeTour: () => void;
  onGoToStep: (idx: number) => void;
  onFocusStepTarget: (idx: number) => void;
  onOpenNewTask: () => void;
  onJumpToRules: () => void;
  onJumpToBoard: () => void;
}

export function GuidedTourDock({
  steps = TOUR_STEPS,
  canTeamTasks = true,
  canTeamExp = true,
  tourActive,
  tourMinimized,
  tourStepIdx,
  tourCompletedIds,
  tourWelcomeOpen,
  tourFinishOpen,
  occluded = false,
  needsTaskFirst = false,
  hasSavedProgress = false,
  onSetMinimized,
  onSetActive,
  onSetWelcomeOpen,
  onSetFinishOpen,
  onStartTour,
  onResumeTour,
  onGoToStep,
  onFocusStepTarget,
  onOpenNewTask,
  onJumpToRules,
  onJumpToBoard,
}: GuidedTourDockProps) {
  const step = steps[tourStepIdx];
  const miniPillRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!tourActive || tourMinimized || occluded) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      onSetMinimized(true);
      window.setTimeout(() => miniPillRef.current?.focus(), 60);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [tourActive, tourMinimized, occluded, onSetMinimized]);

  // Hide both dock and mini pill while any business modal/drawer is open
  const showDock = tourActive && !tourMinimized && !occluded && Boolean(step);
  const showMiniPill = tourActive && tourMinimized && !occluded;

  return (
    <>
      <AnimatePresence>
        {showDock && step && (
          <motion.aside
            key="tour-dock"
            role="region"
            aria-label="团队任务全程引导"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 10, scale: 0.96 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className={styles.tourDock}
          >
            <div className={styles.tourDockAccent} />
            <div className={styles.tourDockBody}>
              <div className={styles.tourDockHeader}>
                <div className={styles.tourDockBadges}>
                  <span className={styles.tourBrandBadge}>
                    {step.actLabel} · {tourStepIdx + 1}/{steps.length}
                  </span>
                </div>
                <div className={styles.tourDockActions}>
                  <Tooltip title="高亮目标位置">
                    <button
                      type="button"
                      aria-label="高亮目标位置"
                      className={styles.tourIconBtn}
                      onClick={() => onFocusStepTarget(tourStepIdx)}
                    >
                      <LocateFixed size={14} />
                    </button>
                  </Tooltip>
                  <Tooltip title="收起到角落（Esc）">
                    <button
                      type="button"
                      aria-label="收起引导"
                      className={styles.tourIconBtn}
                      onClick={() => {
                        onSetMinimized(true);
                        window.setTimeout(() => miniPillRef.current?.focus(), 60);
                      }}
                    >
                      <Minus size={14} />
                    </button>
                  </Tooltip>
                  <Tooltip title="退出全程引导">
                    <button
                      type="button"
                      aria-label="退出引导"
                      className={styles.tourIconBtn}
                      onClick={() => {
                        onSetActive(false);
                        const topBtn = document.querySelector<HTMLButtonElement>(
                          '[data-tour-entry="top-bar"]',
                        );
                        window.setTimeout(() => topBtn?.focus(), 40);
                      }}
                    >
                      <X size={14} />
                    </button>
                  </Tooltip>
                </div>
              </div>

              <div className={styles.tourStepStrip} aria-label="引导步骤进度">
                {steps.map((st, idx) => {
                  const done = tourCompletedIds.includes(st.id);
                  const active = idx === tourStepIdx;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      title={`第 ${st.stepNo} 步 · ${st.title}${done ? "（已完成）" : ""}`}
                      aria-label={`第 ${st.stepNo} 步：${st.title}${done ? "，已完成" : ""}`}
                      aria-current={active ? "step" : undefined}
                      className={styles.tourStepSegBtn}
                      onClick={() => onGoToStep(idx)}
                    >
                      <span
                        className={`${styles.tourStepSegBar} ${
                          active
                            ? styles.tourStepSegActive
                            : done
                            ? styles.tourStepSegDone
                            : ""
                        }`}
                      />
                    </button>
                  );
                })}
              </div>

              <div className={styles.tourTitle}>
                {step.stepNo}. {step.title}
              </div>
              <div className={styles.tourGoal}>
                <strong>为什么：</strong>
                {step.why}
              </div>

              <div className={styles.tourHintBox}>
                <MousePointerClick size={13} className={styles.tourHintIcon} />
                <div className={styles.tourHintLines}>
                  {needsTaskFirst ? (
                    <div>
                      <strong>先准备一条任务：</strong>
                      当前还没有带初稿的任务，先新建任务，等第 1 版出来后再体验这一步。
                    </div>
                  ) : (
                    <>
                      <div>
                        <strong>怎么做：</strong>
                        {step.todo}
                      </div>
                      <div className={styles.tourExpectLine}>
                        <strong>你会看到：</strong>
                        {step.expect}
                      </div>
                    </>
                  )}
                </div>
              </div>

              <div className={styles.tourDockFooter}>
                {needsTaskFirst ? (
                  <Button
                    type="primary"
                    className={styles.tourPrimaryBtn}
                    icon={<Plus size={13} />}
                    onClick={onOpenNewTask}
                  >
                    新建任务
                  </Button>
                ) : (
                  <Button
                    type="primary"
                    className={styles.tourPrimaryBtn}
                    icon={<LocateFixed size={13} />}
                    onClick={() => onFocusStepTarget(tourStepIdx)}
                  >
                    {step.focusBtnLabel}
                  </Button>
                )}
                <div className={styles.tourFooterSecondary}>
                  {tourStepIdx > 0 && (
                    <button
                      type="button"
                      className={styles.tourGhostBtn}
                      onClick={() => onGoToStep(tourStepIdx - 1)}
                    >
                      上一步
                    </button>
                  )}
                  <button
                    type="button"
                    className={styles.tourGhostBtn}
                    onClick={() => {
                      if (tourStepIdx + 1 >= steps.length) {
                        onSetActive(false);
                        onSetFinishOpen(true);
                      } else {
                        onGoToStep(tourStepIdx + 1);
                      }
                    }}
                  >
                    {tourStepIdx + 1 >= steps.length ? "完成引导" : "下一步"}
                  </button>
                </div>
              </div>
            </div>
          </motion.aside>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showMiniPill && (
          <motion.button
            ref={miniPillRef}
            key="tour-mini-pill"
            type="button"
            aria-label={`展开全程引导，当前第 ${tourStepIdx + 1} 步，共 ${steps.length} 步`}
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className={styles.tourMiniPill}
            onClick={() => onSetMinimized(false)}
          >
            <Compass size={14} className={styles.tourMiniIcon} />
            <span>
              全程引导 {tourStepIdx + 1}/{steps.length}
            </span>
          </motion.button>
        )}
      </AnimatePresence>

      <Modal
        open={tourWelcomeOpen}
        onCancel={() => onSetWelcomeOpen(false)}
        title="5 步上手团队任务"
        width={480}
        footer={
          hasSavedProgress ? (
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button onClick={() => onSetWelcomeOpen(false)}>稍后再说</Button>
              <Button onClick={onStartTour}>重新开始</Button>
              <Button type="primary" onClick={onResumeTour}>
                继续引导（第 {tourStepIdx + 1} 步）
              </Button>
            </div>
          ) : (
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <Button onClick={() => onSetWelcomeOpen(false)}>稍后再说</Button>
              <Button type="primary" onClick={onStartTour}>
                开始引导
              </Button>
            </div>
          )
        }
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.7, marginBottom: 12 }}>
          从「我的 AI」定要求，到「团队任务」发起、修改和核对，最后把好做法存进「团队要求」。你可以边看边做，也可以随时收起。
        </p>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            padding: "12px 14px",
            borderRadius: 10,
            background: "var(--bg-surface-2)",
            fontSize: 13,
            lineHeight: 1.65,
            marginBottom: 12,
          }}
        >
          {steps.map((st) => {
            const done = tourCompletedIds.includes(st.id);
            return (
              <div
                key={st.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span>
                  <strong>
                    {st.stepNo}. {st.title}
                  </strong>
                </span>
                {done && (
                  <span
                    style={{
                      fontSize: 11.5,
                      color: "var(--accent-green)",
                      fontWeight: 600,
                    }}
                  >
                    已完成
                  </span>
                )}
              </div>
            );
          })}
        </div>
        <p
          style={{
            fontSize: 12,
            color: "var(--text-muted)",
            marginBottom: 0,
          }}
        >
          引导只在当前工作区高亮提示，不会清空或改动已有任务。
        </p>
      </Modal>

      <Modal
        open={tourFinishOpen}
        onCancel={() => onSetFinishOpen(false)}
        title="引导已结束"
        footer={[
          ...(canTeamExp
            ? [
                <Button key="rules" onClick={onJumpToRules}>
                  查看团队要求
                </Button>,
              ]
            : []),
          ...(canTeamTasks
            ? [
                <Button key="board" type="primary" onClick={onJumpToBoard}>
                  回到团队任务
                </Button>,
              ]
            : [
                <Button
                  key="close"
                  type="primary"
                  onClick={() => onSetFinishOpen(false)}
                >
                  关闭
                </Button>,
              ]),
        ]}
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.75 }}>
          可以回到团队任务试着发起一条任务，也可以先补充团队要求。
        </p>
        <p
          style={{
            fontSize: 12.5,
            color: "var(--text-muted)",
            marginBottom: 0,
          }}
        >
          随时可以点页面右上角的「全程引导」再次查看。
        </p>
      </Modal>
    </>
  );
}
