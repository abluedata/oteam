import { Button, Modal, Tooltip } from "antd";
import { Compass, LocateFixed, Minus, MousePointerClick, X, Zap } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { TOUR_STEPS } from "../aiTeamUtils";
import styles from "../AiTeamWorkspace.module.less";

export interface GuidedTourDockProps {
  tourActive: boolean;
  tourMinimized: boolean;
  tourStepIdx: number;
  tourBusy: boolean;
  tourCompletedIds: string[];
  tourWelcomeOpen: boolean;
  tourFinishOpen: boolean;
  onSetMinimized: (next: boolean) => void;
  onSetActive: (next: boolean) => void;
  onSetWelcomeOpen: (next: boolean) => void;
  onSetFinishOpen: (next: boolean) => void;
  onStartTour: () => void;
  onGoToStep: (idx: number) => void;
  onSyncStepView: (idx: number) => void;
  onRunAssist: () => void;
  onJumpToExp: () => void;
  onJumpToBoard: () => void;
}

export function GuidedTourDock({
  tourActive,
  tourMinimized,
  tourStepIdx,
  tourBusy,
  tourCompletedIds,
  tourWelcomeOpen,
  tourFinishOpen,
  onSetMinimized,
  onSetActive,
  onSetWelcomeOpen,
  onSetFinishOpen,
  onStartTour,
  onGoToStep,
  onSyncStepView,
  onRunAssist,
  onJumpToExp,
  onJumpToBoard,
}: GuidedTourDockProps) {
  const step = TOUR_STEPS[tourStepIdx];

  return (
    <>
      <AnimatePresence>
        {tourActive && !tourMinimized && step && (
          <motion.div
            key="tour-dock"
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
                  智能组织全流程 · {tourStepIdx + 1}/{TOUR_STEPS.length}
                </span>
                <span className={styles.tourStageBadge}>{step.stageLabel}</span>
              </div>
              <div className={styles.tourDockActions}>
                <Tooltip title="定位高亮目标">
                  <button
                    type="button"
                    aria-label="定位"
                    className={styles.tourIconBtn}
                    onClick={() => onSyncStepView(tourStepIdx)}
                  >
                    <LocateFixed size={14} />
                  </button>
                </Tooltip>
                <Tooltip title="最小化">
                  <button
                    type="button"
                    aria-label="最小化"
                    className={styles.tourIconBtn}
                    onClick={() => onSetMinimized(true)}
                  >
                    <Minus size={14} />
                  </button>
                </Tooltip>
                <Tooltip title="退出引导">
                  <button
                    type="button"
                    aria-label="退出"
                    className={styles.tourIconBtn}
                    onClick={() => onSetActive(false)}
                  >
                    <X size={14} />
                  </button>
                </Tooltip>
              </div>
            </div>

            <div className={styles.tourStepStrip} aria-label="引导步骤进度">
              {TOUR_STEPS.map((st, idx) => {
                const done = tourCompletedIds.includes(st.id);
                const active = idx === tourStepIdx;
                return (
                  <button
                    key={st.id}
                    type="button"
                    title={`第 ${st.stepNo} 步 · ${st.title}（${st.stageLabel}）`}
                    aria-label={`第 ${st.stepNo} 步：${st.title}`}
                    className={`${styles.tourStepSeg} ${
                      active
                        ? styles.tourStepSegActive
                        : done
                        ? styles.tourStepSegDone
                        : ""
                    }`}
                    onClick={() => onGoToStep(idx)}
                  />
                );
              })}
            </div>

            <div className={styles.tourTitle}>{step.title}</div>
            <div className={styles.tourGoal}>{step.goal}</div>

            <div className={styles.tourHintBox}>
              <MousePointerClick size={13} className={styles.tourHintIcon} />
              <span>
                <strong>操作指引：</strong>
                {step.actionHint}
              </span>
            </div>

            <div className={styles.tourDockFooter}>
              <Button
                type="primary"
                className={styles.tourPrimaryBtn}
                icon={<Zap size={13} />}
                loading={tourBusy}
                onClick={onRunAssist}
              >
                {step.assistLabel}
              </Button>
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
                    if (tourStepIdx + 1 >= TOUR_STEPS.length) {
                      onSetActive(false);
                      onSetFinishOpen(true);
                    } else {
                      onGoToStep(tourStepIdx + 1);
                    }
                  }}
                >
                  {tourStepIdx + 1 >= TOUR_STEPS.length ? "完成" : "跳过"}
                </button>
              </div>
            </div>
          </div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {tourActive && tourMinimized && (
          <motion.button
            key="tour-mini-pill"
            type="button"
            initial={{ opacity: 0, y: 10, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            className={styles.tourMiniPill}
            onClick={() => onSetMinimized(false)}
          >
            <Compass size={14} className={styles.tourMiniIcon} />
            <span>
              引导进度 {tourStepIdx + 1}/{TOUR_STEPS.length}
            </span>
          </motion.button>
        )}
      </AnimatePresence>

      <Modal
        open={tourWelcomeOpen}
        onCancel={() => onSetWelcomeOpen(false)}
        onOk={onStartTour}
        title="🧭 7 步走通「智能组织协作」全流程"
        okText="开始 7 步引导"
        width={540}
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.75, marginBottom: 10 }}>
          以「客户 A 会员积分系统需求方案」为主线，带您串联整个智能组织的 4 大核心空间，走通完整业务闭环：
        </p>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            padding: "10px 12px",
            borderRadius: 10,
            background: "var(--bg-surface-2)",
            fontSize: 12.5,
            lineHeight: 1.6,
            marginBottom: 12,
          }}
        >
          {TOUR_STEPS.map((st) => (
            <div key={st.id}>
              <strong>
                {st.stepNo}. {st.title}
              </strong>{" "}
              ·{" "}
              <span style={{ color: "var(--text-secondary)" }}>
                [{st.stageLabel}] {st.goal}
              </span>
            </div>
          ))}
        </div>
        <p
          style={{
            fontSize: 12,
            color: "var(--text-muted)",
            marginBottom: 0,
          }}
        >
          安全说明：本引导直接在您当前登录账号与团队工作区内安全运行，支持手动实操或每步一键体验，不会清空或覆盖已有真实数据。
        </p>
      </Modal>

      <Modal
        open={tourFinishOpen}
        onCancel={() => onSetFinishOpen(false)}
        title="🎉 智能组织全流程闭环已完成！"
        footer={[
          <Button key="restart" onClick={onStartTour}>
            重新体验
          </Button>,
          <Button key="exp" onClick={onJumpToExp}>
            查看团队经验库
          </Button>,
          <Button key="board" type="primary" onClick={onJumpToBoard}>
            回到组织看板
          </Button>,
        ]}
      >
        <p style={{ fontSize: 13.5, lineHeight: 1.75 }}>
          您已经完整走通了智能组织的核心协作闭环：
          <br />
          <strong>角色库编排</strong> → <strong>我的 AI 提炼 #M-xxx 约束</strong> →{" "}
          <strong>组织看板发起多角色交付 v1</strong> → <strong>团队对话只读溯源引用</strong> →{" "}
          <strong>退回自动修订 v2</strong> → <strong>Diff 核验与 human_only 验收</strong> →{" "}
          <strong>独立审核发布团队经验</strong>。
        </p>
        <p
          style={{
            fontSize: 12.5,
            color: "var(--text-muted)",
            marginBottom: 0,
          }}
        >
          后续新建同项目任务时，已发布的团队经验与项目要求会自动参与匹配与溯源。
        </p>
      </Modal>
    </>
  );
}
