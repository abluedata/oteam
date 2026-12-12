import type { RemoteEvent, Snapshot } from "../../api/modules/remote/types";

const replayStream = {
  target_type: "team_task",
  target_id: "T1",
  run_id: "R3",
  status: "running",
  generation: 7,
  requirements_version: 2,
  stream_id: "replay",
  epoch: 1,
} as const;

export const replaySnapshot: Snapshot = {
  ...replayStream,
  through_seq: 0,
  messages: [],
  pending: [],
  appends: [],
  steps: [],
};

export function replayEvents(language: string): RemoteEvent[] {
  const encoder = new TextEncoder();
  let offset = 0;
  return Array.from({ length: 200 }, (_, i) => {
    const seq = i + 1;
    const delta = language.startsWith("zh")
      ? `第 ${seq} 条，完成核对。\n`
      : `Item ${seq} checked.\n`;
    const event = {
      ...replayStream,
      seq,
      kind: "delta",
      message_id: "M1",
      speaker_id: "A",
      delta,
      offset,
    };
    offset += encoder.encode(delta).length;
    return event;
  });
}

export function playReplay(
  events: RemoteEvent[],
  deliver: (event: RemoteEvent) => void,
) {
  let index = 0;
  const emit = () => {
    deliver(events[index++]);
    if (index < events.length)
      timer = window.setTimeout(emit, index === 80 ? 1050 : 50);
  };
  let timer = window.setTimeout(emit, 50);
  return () => window.clearTimeout(timer);
}
