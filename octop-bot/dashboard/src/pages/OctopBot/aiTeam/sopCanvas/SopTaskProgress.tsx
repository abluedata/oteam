import { useEffect, useRef } from "react";
import type { TaskSopRun } from "../../../../api/modules/octopBot/sop";
import styles from "../../AiTeamWorkspace.module.less";
import { runtimeStatusMeta } from "./SopCanvasNodeCard";

export function SopTaskProgress({
  run,
  onOpenCanvas,
}: {
  run: TaskSopRun;
  onOpenCanvas: () => void;
}) {
  const activeStep = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    activeStep.current?.scrollIntoView?.({
      block: "nearest",
      inline: "nearest",
    });
  }, [run.active_node_id]);

  return (
    <div className={styles.pipelineBar} role="group" aria-label="SOP 协同进度">
      <button
        type="button"
        className={styles.iconChipBtn}
        onClick={onOpenCanvas}
      >
        SOP 运行态画布
      </button>
      <div className={styles.sopProgressTrack}>
        <span className={styles.stripLabel}>
          {run.sop_name} v{run.sop_version}
        </span>
        {run.graph.nodes.map((node) => {
          const state = run.node_states[node.id];
          const active = node.id === run.active_node_id;
          const { label, pillClass } = runtimeStatusMeta(
            node.kind,
            state.status,
          );
          return (
            <span
              key={node.id}
              ref={active ? activeStep : undefined}
              className={styles.pipeStep}
              aria-current={active ? "step" : undefined}
            >
              <span>{node.name}</span>
              <span className={`${styles.sopStatusPill} ${pillClass}`}>
                {label}
              </span>
            </span>
          );
        })}
      </div>
    </div>
  );
}
