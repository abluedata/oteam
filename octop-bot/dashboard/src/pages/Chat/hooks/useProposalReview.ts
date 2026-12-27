import { useCallback, useEffect, useRef, useState } from "react";
import {
  organizationMessagesApi,
  type DispatchReviewRequest,
  type DispatchReviewResult,
} from "../../../api/modules/organizationMessages";
import { parseApiError } from "../../../utils/apiError";
import { useDispatchReceipts } from "./useDispatchReceipts";
import type { DispatchProposal } from "../utils/dispatchProposal";

type Change = Pick<
  DispatchReviewRequest,
  "action" | "instruction" | "assistant" | "answers"
>;

export function useProposalReview(
  original: DispatchProposal,
  sourceId?: string | null,
) {
  const receipts = useDispatchReceipts();
  const [result, setResult] = useState<DispatchReviewResult>();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const [expired, setExpired] = useState(false);
  const { version, proposal_id, expires_at } = original;
  const stale =
    expired ||
    !version ||
    !original.action ||
    !original.original_text ||
    !expires_at ||
    expires_at <= Date.now() / 1000;
  useEffect(() => {
    if (!expires_at || stale) return;
    const delay = expires_at * 1000 - Date.now();
    if (delay > 2147483647) return;
    const timer = window.setTimeout(() => setExpired(true), delay);
    return () => window.clearTimeout(timer);
  }, [stale, expires_at]);

  const dispatched =
    result?.state === "accepted" || receipts.accepted(original);
  const stopped = result?.state === "stopped" || receipts.stopped(original);
  const fromSession = !dispatched && receipts.legacy(original);
  useEffect(() => {
    if (fromSession || result?.state === "accepted") receipts.record(original);
    if (result?.state === "stopped") receipts.record(original, "stopped");
  }, [fromSession, original, receipts, result?.state]);

  // A restored transcript contains the first card only. Always use the server's
  // current version before enabling actions. Never cache instructions or answers.
  const canRead = Boolean(sourceId && !stale && !stopped);
  const request = useCallback(async (body: DispatchReviewRequest) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    try {
      setResult(await organizationMessagesApi.reviewProposal(body));
      setEditing(false);
    } catch (err) {
      const reason = parseApiError(err)?.details?.reason;
      setError(typeof reason === "string" ? reason : "unknown");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, []);
  const load = useCallback(async () => {
    if (!canRead || !sourceId || !version) return;
    await request({
      source_id: sourceId,
      proposal_id,
      version,
      action: "inspect",
    });
  }, [canRead, sourceId, proposal_id, version, request]);
  useEffect(() => {
    void load();
  }, [load]);

  const revised = result && result.proposal_id !== original.proposal_id;
  const proposal = revised
    ? {
        ...original,
        proposal_id: result.proposal_id,
        version: result.version,
        experts: result.experts,
        questions: result.questions,
        summary: result.instruction,
      }
    : original;
  async function change(patch: Change) {
    if (!sourceId || !proposal.version || !result || !canRead || dispatched)
      return;
    await request({
      source_id: sourceId,
      proposal_id: proposal.proposal_id,
      version: proposal.version,
      ...patch,
    });
  }
  return {
    proposal,
    result,
    revised,
    stale,
    dispatched,
    stopped,
    fromSession,
    editing,
    setEditing,
    busy,
    error,
    load,
    change,
    visible: canRead && !dispatched,
    locked: editing || busy || Boolean(error) || (canRead && !result),
    record: () => receipts.record(original),
  };
}
