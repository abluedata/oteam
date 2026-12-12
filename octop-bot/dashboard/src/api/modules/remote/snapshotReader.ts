import { sameScope, type Scope, type Snapshot } from "./types";

const MAX_BYTES = 32 * 1024 * 1024;
const PART_BYTES = 256 * 1024;
const encoder = new TextEncoder();

export type SnapshotFrame =
  | {
      type: "snapshot_begin";
      head: Snapshot;
      total: number;
      oversized?: boolean;
    }
  | { type: "snapshot_part"; offset: number; data: string };

// Hold only one pinned snapshot. Offsets count bytes of the original JSON,
// including its escaping, so a multibyte character cannot shift a later part.
export class SnapshotReader {
  private parts: string[] = [];
  private total = 0;
  private offset = 0;
  private head?: Snapshot;

  private readonly target: Scope & { run_id?: string };
  private readonly next: (offset: number) => void;
  private readonly preview?: (value: Snapshot) => void;

  constructor(
    target: Scope & { run_id?: string },
    next: (offset: number) => void,
    preview?: (value: Snapshot) => void,
  ) {
    this.target = target;
    this.next = next;
    this.preview = preview;
  }

  receive(frame: SnapshotFrame): Snapshot | undefined {
    if (frame.type === "snapshot_begin") {
      const { head, total } = frame;
      if (
        this.head ||
        !sameScope(head, this.target) ||
        head.run_id !== this.target.run_id ||
        !Number.isSafeInteger(head.generation) ||
        head.generation < 0
      )
        throw new Error("invalid snapshot scope");
      this.head = head;
      this.preview?.({
        ...head,
        messages: [],
        pending: [],
        appends: [],
        steps: [],
        confirmations: [],
        rejections: [],
      });
      if (
        frame.oversized ||
        !Number.isSafeInteger(total) ||
        total < 1 ||
        total > MAX_BYTES
      )
        throw new Error("snapshot too large");
      this.total = total;
    } else {
      if (
        !this.head ||
        frame.offset !== this.offset ||
        typeof frame.data !== "string" ||
        !frame.data ||
        frame.data.length > PART_BYTES ||
        this.parts.length >= Math.ceil(MAX_BYTES / (PART_BYTES - 3))
      )
        throw new Error("invalid snapshot part");
      const size = encoder.encode(frame.data).length;
      if (size > PART_BYTES || this.offset + size > this.total)
        throw new Error("invalid snapshot size");
      this.offset += size;
      this.parts.push(frame.data);
      if (this.offset === this.total) {
        const snapshot = JSON.parse(this.parts.join("")) as Snapshot;
        if (
          !sameScope(snapshot, this.head) ||
          snapshot.run_id !== this.head.run_id ||
          snapshot.epoch !== this.head.epoch ||
          snapshot.stream_id !== this.head.stream_id ||
          snapshot.through_seq !== this.head.through_seq ||
          snapshot.generation !== this.head.generation
        )
          throw new Error("snapshot version mismatch");
        return snapshot;
      }
    }
    this.next(this.offset);
  }
}
