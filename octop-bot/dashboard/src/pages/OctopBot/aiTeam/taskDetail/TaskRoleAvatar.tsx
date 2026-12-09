import { publicUrl } from "../../../../utils/publicUrl";
import { resolveAiRoleVisualKind } from "./taskDetailHelpers";
import styles from "../../AiTeamWorkspace.module.less";

export function AiRoleAvatar({
  agentId,
  senderName,
  slot,
}: {
  agentId: string;
  senderName: string;
  slot?: string;
}) {
  const kind = resolveAiRoleVisualKind(agentId, senderName, slot);
  const svgPath =
    kind === "plan"
      ? "assets/svg/avatar-ai-planner.svg"
      : kind === "check"
      ? "assets/svg/avatar-ai-checker.svg"
      : "assets/svg/avatar-ai-executor.svg";

  return (
    <img src={publicUrl(svgPath)} alt="" className={styles.aiRoleAvatar} />
  );
}
