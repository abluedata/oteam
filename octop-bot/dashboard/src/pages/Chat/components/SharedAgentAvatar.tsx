import type { ComponentProps } from "react";
import type { WorkspaceBot } from "../../../api/modules/octopBot/botWorkspace";
import { BotCharacter } from "../../OctopBot/BotCharacter";
import ExpertAgentAvatar from "./ExpertAgentAvatar";

type Props = ComponentProps<typeof ExpertAgentAvatar> & {
  bot?: WorkspaceBot;
  motion?: ComponentProps<typeof BotCharacter>["state"];
};

export function SharedAgentAvatar({ bot, motion, ...expert }: Props) {
  if (bot?.avatar || bot?.is_main) {
    return (
      <BotCharacter
        bot={bot}
        size={expert.size}
        state={motion}
        animatedPortrait={false}
        badges={false}
      />
    );
  }
  return (
    <ExpertAgentAvatar
      {...expert}
      iconUrl={expert.iconUrl ?? bot?.icon_url}
      iconName={expert.iconName ?? bot?.icon_name}
      color={expert.color ?? bot?.color}
    />
  );
}
