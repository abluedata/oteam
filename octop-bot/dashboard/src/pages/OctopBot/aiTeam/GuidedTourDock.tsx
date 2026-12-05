import { useEffect, useRef } from "react";
import { Button, Modal, Tooltip } from "antd";
import {
  Check,
  Compass,
  LocateFixed,
  MessageSquare,
  Minus,
  MousePointerClick,
  Plus,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { TOUR_STEPS, type TourStepDef } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

export type GuidedTourPlacement = "workspace" | "detail" | "chat";

export interface GuidedTourDockProps {
  steps?: readonly TourStepDef[];
  placement?: GuidedTourPlacement;
  canChat?: boolean;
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
  hasInProgressTask?: boolean;
  needsChatFirst?: boolean;
  hasSavedProgress?: boolean;
  onSetMinimized: (next: boolean) => void;
  onSetActive: (next: boolean) => void;
  onSetWelcomeOpen: (next: boolean) => void;
  onSetFinishOpen: (next: boolean) => void;
  onStartTour: () => void;
  onRestartTour?: () => void;
  onResumeTour: () => void;
  onGoToStep: (idx: number) => void;
  onFocusStepTarget: (idx: number) => void;
  onOpenNewTask: () => void;
  onOpenInProgressTask?: () => void;
  onOpenChat?: () => void;
  onJumpToRules: () => void;
  onJumpToBoard: () => void;
}

export function GuidedTourDock({
  steps = TOUR_STEPS,
  placement = "workspace",
  canChat = true,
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
  hasInProgressTask = false,
  needsChatFirst = false,
  hasSavedProgress = false,
  onSetMinimized,
  onSetActive,
  onSetWelcomeOpen,
  onSetFinishOpen,
  onStartTour,
  onRestartTour,
  onResumeTour,
  onGoToStep,
  onFocusStepTarget,
  onOpenNewTask,
  onOpenInProgressTask,
  onOpenChat,
  onJumpToRules,
  onJumpToBoard,
}: GuidedTourDockProps) {
  const step = steps[tourStepIdx];
  const miniPillRef = useRef<HTMLButtonElement | null>(null);
  const showDock = tourActive && !tourMinimized && !occluded && Boolean(step);
  const showMiniPill = tourActive && tourMinimized && !occluded;

  useEffect(() => {
    if (!showDock) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape") {
        onSetMinimized(true);
        window.setTimeout(() => miniPillRef.current?.focus(), 60);
        return;
      }
      const target = e.target instanceof Element ? e.target : null;
      if (
        target?.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        return;
      }
      if (e.key === "ArrowLeft" && tourStepIdx > 0) {
        e.preventDefault();
        onGoToStep(tourStepIdx - 1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (tourStepIdx + 1 >= steps.length) {
          onSetActive(false);
          onSetFinishOpen(true);
        } else {
          onGoToStep(tourStepIdx + 1);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    showDock,
    tourStepIdx,
    steps.length,
    onSetMinimized,
    onGoToStep,
    onSetActive,
    onSetFinishOpen,
  ]);

  const isStepDone = Boolean(step && tourCompletedIds.includes(step.id));
  const completedVisibleCount = steps.filter((st) =>
    tourCompletedIds.includes(st.id),
  ).length;

  const dockPlacementClass =
    placement === "chat"
      ? styles.tourDockPlacementChat
      : placement === "detail"
      ? styles.tourDockPlacementDetail
      : "";
  const miniPlacementClass =
    placement === "chat"
      ? styles.tourMiniPillChat
      : placement === "detail"
      ? styles.tourMiniPillDetail
      : "";

  const isChatStepOnChatPage =
    placement === "chat" && step?.id === "define_rule";
  const primaryLabel = step
    ? isChatStepOnChatPage
      ? needsChatFirst
        ? "去输入对话"
        : "找到流转按钮"
      : step.focusBtnLabel
    : "";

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
            className={`${styles.tourDock} ${dockPlacementClass}`}
          >
            <div className={styles.tourDockAccent} />
            <div className={styles.tourDockBody}>
              <div className={styles.tourDockHeader}>
                <div className={styles.tourDockBadges}>
                  <span className={styles.tourBrandBadge}>
                    {step.actLabel} · {tourStepIdx + 1}/{steps.length}
                  </span>
                  {isStepDone && (
                    <span className={styles.tourDoneBadge}>
                      <Check size={11} strokeWidth={2.5} />
                      <span>已完成</span>
                    </span>
                  )}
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
                        window.setTimeout(
                          () => miniPillRef.current?.focus(),
                          60,
                        );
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
                        const topBtn =
                          document.querySelector<HTMLButtonElement>(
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

              <div
                className={styles.tourStepStrip}
                style={{
                  gridTemplateColumns: `repeat(${Math.max(
                    1,
                    steps.length,
                  )}, minmax(0, 1fr))`,
                }}
                aria-label="引导步骤进度"
              >
                {steps.map((st, idx) => {
                  const done = tourCompletedIds.includes(st.id);
                  const active = idx === tourStepIdx;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      title={`第 ${st.stepNo} 步 · ${st.title}${
                        done ? "（已完成）" : ""
                      }`}
                      aria-label={`第 ${st.stepNo} 步：${st.title}${
                        done ? "，已完成" : ""
                      }`}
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
                    hasInProgressTask ? (
                      <div>
                        <strong>正在准备初稿：</strong>
                        已有任务还在生成第 1
                        版，等初稿出来后再体验这一步，也可以先看看当前进度。
                      </div>
                    ) : (
                      <div>
                        <strong>先准备一条任务：</strong>
                        当前还没有带初稿的任务，先新建任务，等第 1
                        版出来后再体验这一步。
                      </div>
                    )
                  ) : isChatStepOnChatPage && needsChatFirst ? (
                    <>
                      <div>
                        <strong>先聊出一条结论：</strong>
                        当前对话还没有消息，先在下方输入框和 AI 聊清楚要求。
                      </div>
                      <div className={styles.tourExpectLine}>
                        <strong>你会看到：</strong>
                        消息发出后，每条消息旁会出现「流转到团队」图标，点开选「记为团队要求」即可。
                      </div>
                    </>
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
                  hasInProgressTask && onOpenInProgressTask ? (
                    <Button
                      type="primary"
                      className={styles.tourPrimaryBtn}
                      icon={<LocateFixed size={13} />}
                      onClick={onOpenInProgressTask}
                    >
                      查看当前任务
                    </Button>
                  ) : (
                    <Button
                      type="primary"
                      className={styles.tourPrimaryBtn}
                      icon={<Plus size={13} />}
                      onClick={onOpenNewTask}
                    >
                      新建任务
                    </Button>
                  )
                ) : (
                  <Button
                    type="primary"
                    className={styles.tourPrimaryBtn}
                    icon={
                      isChatStepOnChatPage && needsChatFirst ? (
                        <MessageSquare size={13} />
                      ) : (
                        <LocateFixed size={13} />
                      )
                    }
                    onClick={() => onFocusStepTarget(tourStepIdx)}
                  >
                    {primaryLabel}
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
            aria-label={`展开全程引导，当前第 ${tourStepIdx + 1} 步，共 ${
              steps.length
            } 步`}
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className={`${styles.tourMiniPill} ${miniPlacementClass}`}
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
        title={`${steps.length} 步上手团队任务`}
        width={480}
        footer={
          hasSavedProgress ? (
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}
            >
              <Button onClick={() => onSetWelcomeOpen(false)}>稍后再说</Button>
              <Button onClick={onRestartTour ?? onStartTour}>重新开始</Button>
              <Button type="primary" onClick={onResumeTour}>
                继续引导（第 {tourStepIdx + 1} 步）
              </Button>
            </div>
          ) : (
            <div
              style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}
            >
              <Button onClick={() => onSetWelcomeOpen(false)}>稍后再说</Button>
              <Button type="primary" onClick={onStartTour}>
                开始引导
              </Button>
            </div>
          )
        }
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.7, marginBottom: 12 }}>
          从「对话」定要求，到「团队任务」发起、修改和核对，最后把好做法存进「团队要求」。你可以边看边做，也可以随时收起。
        </p>
        <div className={styles.tourWelcomeList}>
          {steps.map((st, idx) => {
            const done = tourCompletedIds.includes(st.id);
            return (
              <button
                key={st.id}
                type="button"
                className={styles.tourWelcomeStepBtn}
                onClick={() => {
                  onSetWelcomeOpen(false);
                  onSetActive(true);
                  onSetMinimized(false);
                  onGoToStep(idx);
                }}
              >
                <span>
                  <strong>
                    {st.stepNo}. {st.title}
                  </strong>
                </span>
                {done && (
                  <span className={styles.tourWelcomeStepDone}>已完成</span>
                )}
              </button>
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
          引导只在当前工作区高亮提示，不会清空或改动已有任务；点任意步骤可从该步开始。
        </p>
      </Modal>

      <Modal
        open={tourFinishOpen}
        onCancel={() => onSetFinishOpen(false)}
        title="引导已结束"
        footer={[
          ...(canChat && onOpenChat
            ? [
                <Button
                  key="chat"
                  onClick={() => {
                    onSetFinishOpen(false);
                    onOpenChat();
                  }}
                >
                  去对话试试
                </Button>,
              ]
            : []),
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
        <p style={{ fontSize: 13.5, lineHeight: 1.75, marginBottom: 8 }}>
          {completedVisibleCount > 0
            ? `你已体验完成 ${completedVisibleCount}/${steps.length} 步。`
            : "核心流程都看了一遍。"}{" "}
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
