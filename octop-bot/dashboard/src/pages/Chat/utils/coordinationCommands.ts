import type { EnqueueChatItemInput } from "../hooks/useChatMessageQueue";

type Command = { kind: "team" } | { kind: "delegate"; instruction: string };

/** Parse only documented commands. Ordinary prose belongs to the private chief. */
export function coordinationCommand(value: string): Command | null {
  let text = value.trim();
  const slash = "/delegate";
  if (
    text.slice(0, slash.length).toLowerCase() === slash &&
    !text.charAt(slash.length).trim()
  ) {
    return { kind: "delegate", instruction: text.slice(slash.length).trim() };
  }
  if (text.startsWith("小")) {
    text = text.slice(1).trimStart();
    if (!["o", "O", "ｏ", "Ｏ"].includes(text[0])) return null;
    const rest = text.slice(1);
    text = rest;
    while (text.length && (!text[0].trim() || "，,：:".includes(text[0])))
      text = text.slice(1);
    if (rest === text) return null;
  }
  if (text.startsWith("交给团队：") || text.startsWith("交给团队:"))
    return { kind: "team" };
  if (
    text === "派活" ||
    text.startsWith("派活：") ||
    text.startsWith("派活:")
  ) {
    return { kind: "delegate", instruction: text.slice(3).trim() };
  }
  return null;
}

export const MAX_PRIVATE_TEXT = 12000;

export function parallelFile(attachments: EnqueueChatItemInput["attachments"]) {
  if (attachments?.length !== 1) return;
  const [file] = attachments;
  if (
    file.kind !== "file" ||
    !file.textHandoff ||
    !file.workspacePath ||
    !file.filename ||
    !file.textDigest ||
    !/^[a-f0-9]{64}$/.test(file.textDigest)
  )
    return;
  return {
    filename: file.filename,
    workspace_path: file.workspacePath,
    sha256: file.textDigest,
  };
}

export function isParallelText({
  text,
  attachments,
  composerContext: ctx,
}: EnqueueChatItemInput) {
  return (
    (!attachments?.length || (!!text.trim() && !!parallelFile(attachments))) &&
    !ctx?.skills?.length &&
    !ctx?.connectors?.length &&
    !ctx?.knowledgeBaseIds?.length &&
    !ctx?.targetAgents?.length &&
    !text.trimStart().startsWith("/") &&
    Array.from(text).length <= MAX_PRIVATE_TEXT &&
    !coordinationCommand(text)
  );
}
