import type { ComponentProps } from "react";
import type { WorkspaceBot } from "../../../api/modules/octopBot/botWorkspace";
import { BotCharacter, octopCharacter } from "../../OctopBot/BotCharacter";
import ExpertAgentAvatar from "./ExpertAgentAvatar";

type Props = ComponentProps<typeof ExpertAgentAvatar> & {
  bot?: WorkspaceBot;
  motion?: ComponentProps<typeof BotCharacter>["state"];
};

export function SharedAgentAvatar({ bot, motion, ...expert }: Props) {
  if (bot?.avatar || bot?.is_main) {
    const preferMascot =
      bot.avatar?.source === "character" &&
      bot.avatar.shape === octopCharacter.shape;
    const resolvedPhoto = preferMascot
      ? null
      : bot.is_main
      ? bot.icon_url
      : bot.icon_url ?? expert.iconUrl;
    return (
      <BotCharacter
        bot={bot}
        photo={resolvedPhoto}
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
