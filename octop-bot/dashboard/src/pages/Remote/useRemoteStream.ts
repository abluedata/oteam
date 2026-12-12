import {
  sameScope,
  type Snapshot,
  type RemoteEvent,
} from "../../api/modules/remote/types";

const encoder = new TextEncoder();
const maxGap = 128;

// A snapshot starts a fresh stream. Never advance its cursor without committing
// the corresponding bytes. A non-delta may also change steps or permissions.
export class RemoteStream {
  value: Snapshot;
  private waiting = new Map<number, RemoteEvent>();
  private lengths = new Map<string, number>();

  constructor(snapshot: Snapshot) {
    this.value = snapshot;
  }

  receive(event: RemoteEvent): "ignored" | "gap" | "snapshot" | "applied" {
    const current = this.value;
    if (!sameScope(event, current) || event.run_id !== current.run_id)
      return "ignored";
    if (
      event.epoch !== current.epoch ||
      event.stream_id !== current.stream_id ||
      !Number.isSafeInteger(event.seq) ||
      event.seq - current.through_seq > maxGap
    )
      return "snapshot";
    if (event.seq <= current.through_seq) return "ignored";
    if (!this.waiting.has(event.seq)) this.waiting.set(event.seq, event);
    let next = this.waiting.get(this.value.through_seq + 1);
    while (next) {
      if (
        next.kind !== "delta" ||
        next.generation !== this.value.generation ||
        !this.append(next)
      )
        return "snapshot";
      this.waiting.delete(next.seq);
      next = this.waiting.get(this.value.through_seq + 1);
    }
    return this.waiting.size ? "gap" : "applied";
  }

  private append(event: RemoteEvent) {
    const { message_id, speaker_id, offset, delta } = event;
    const key = JSON.stringify([message_id, speaker_id]);
    const messages = this.value.messages.slice();
    const index = messages.findIndex(
      (m) => m.message_id === message_id && m.speaker_id === speaker_id,
    );
    const text = messages[index]?.text ?? "";
    const bytes = this.lengths.get(key) ?? encoder.encode(text).length;
    if (
      bytes !== offset ||
      typeof delta !== "string" ||
      /[\uD800-\uDFFF]/u.test(delta)
    )
      return false;
    messages[index < 0 ? messages.length : index] = {
      message_id,
      speaker_id,
      text: text + delta,
    };
    this.lengths.set(key, bytes + encoder.encode(delta).length);
    this.value = {
      ...this.value,
      through_seq: event.seq,
      status: event.status,
      messages,
    };
    return true;
  }
}
