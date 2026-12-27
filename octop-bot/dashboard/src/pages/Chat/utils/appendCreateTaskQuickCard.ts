export function appendCreateTaskQuickCard<T extends { title: string }>(
  cards: T[],
  onOpenNewTask: (() => void) | undefined,
  title: string,
  description: string,
): T[] {
  if (!onOpenNewTask) return cards;
  const card = {
    title,
    description,
    prompt: "",
    color: "#fff1f0",
    icon_name: "list-todo",
    onAction: onOpenNewTask,
  } as unknown as T;
  const idx = Math.min(2, cards.length);
  return [...cards.slice(0, idx), card, ...cards.slice(idx)];
}
