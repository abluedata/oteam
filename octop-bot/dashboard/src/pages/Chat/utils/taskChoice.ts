import type { ChatMessage } from "../hooks/useChat";
import { chiefToolName } from "./dispatchProposal";

interface TaskChoice {
  title: string;
  task_id: string;
  expert_id: string;
  expert_name: string;
  run_id: string;
  generation: number;
  requirements_version: number;
  action: "append" | "reply" | "reopen";
  question_id?: string;
  question_text?: string;
}

export interface ChoiceCard {
  type: "task_choice";
  command_id: string;
  source_id: string;
  original_text: string;
  choices: TaskChoice[];
}

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function parseCard(message: ChatMessage): ChoiceCard | null {
  const tool = message.toolData;
  if (
    message.status !== "done" ||
    message.role !== "assistant" ||
    chiefToolName(tool?.name) !== "octop_bot_progress" ||
    !tool?.output ||
    tool.errorCode ||
    message.errorInfo ||
    tool.returnCode
  )
    return null;
  try {
    const card: ChoiceCard = JSON.parse(tool.output);
    if (
      card?.type !== "task_choice" ||
      !nonempty(card.command_id) ||
      !/^[0-9a-f]{64}$/.test(card.command_id) ||
      !nonempty(card.source_id) ||
      !nonempty(card.original_text) ||
      !Array.isArray(card.choices) ||
      !card.choices.length ||
      card.choices.length > 12 ||
      !card.choices.every(
        (c) =>
          [c.task_id, c.title, c.run_id, c.expert_id, c.expert_name].every(
            nonempty,
          ) &&
          [c.generation, c.requirements_version].every(
            (n) => Number.isSafeInteger(n) && n > 0,
          ) &&
          ["append", "reply", "reopen"].includes(c.action) &&
          (c.action !== "reply" ||
            (nonempty(c.question_id) && nonempty(c.question_text))),
      )
    )
      return null;
    return card;
  } catch {
    return null;
  }
}

export function separateTaskChoices(messages: ChatMessage[]) {
  const cards: ChoiceCard[] = [];
  const remaining = messages.filter((message) => {
    const card = parseCard(message);
    if (!card) return true;
    if (!cards.some((c) => c.command_id === card.command_id)) cards.push(card);
    return false;
  });
  return { cards, remaining };
}
