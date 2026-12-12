import {
  sameScope,
  type Command,
  type Pending,
  type Snapshot,
} from "../../api/modules/remote/types";

export const decisionActions = {
  prototype: "confirm_prototype",
  decision: "confirm_decision",
  execution: "authorize_execution",
  delivery: "accept_delivery",
};

export function needsRevision(snapshot?: Snapshot) {
  return !!snapshot?.rejections?.some(
    (item) => item.requirements_version === snapshot.requirements_version,
  );
}

export function expired(item: Pending) {
  return item.expires_at > 0 && Date.now() >= item.expires_at * 1000;
}

export function canActOn(
  item: Pending,
  snapshot: Snapshot,
  allowed: (kind: string) => boolean,
) {
  const action = decisionActions[item.kind];
  return (
    !!action &&
    allowed(action) &&
    !expired(item) &&
    (item.requirements_version === undefined ||
      item.requirements_version === snapshot.requirements_version)
  );
}

// Lookup may have found no receipt for a request issued on a previous version.
// Recheck the original ticket and the underlying approval right before retry.
export function canRepeat(
  command: Command,
  snapshot: Snapshot | undefined,
  allowed: (kind: string) => boolean,
) {
  if (!allowed(command.kind)) return false;
  if (command.kind === "resume") return !needsRevision(snapshot);
  if (
    command.kind !== "reject" &&
    !Object.values(decisionActions).includes(command.kind)
  )
    return true;
  if (
    !snapshot ||
    needsRevision(snapshot) ||
    !sameScope(command, snapshot) ||
    command.run_id !== snapshot.run_id ||
    command.generation !== snapshot.generation ||
    command.requirements_version !== snapshot.requirements_version ||
    !["accepted", "running", "waiting"].includes(snapshot.status)
  )
    return false;
  return snapshot.pending.some(
    (item) =>
      item.pending_id === command.pending_id &&
      item.revision === command.revision &&
      item.seat_id === command.seat_id &&
      (command.kind === "reject" ||
        command.kind === decisionActions[item.kind]) &&
      canActOn(item, snapshot, allowed),
  );
}
