import { useEffect, useState } from "react";
import {
  Check,
  FolderGit2,
  RefreshCw,
  ShieldAlert,
  ShieldOff,
  X,
} from "lucide-react";
import type {
  MobileV1Api,
  RepoGrantsOverview,
  RepoRevokeReceipt,
} from "../api/mobileV1Api";
import { tapHaptic } from "../native/capacitorBridge";
import extra from "./MobileV1Extra.module.less";

interface MobileRepoGrantsCardProps {
  groupId: string;
  v1Api?: MobileV1Api;
}

function opLabel(op: string): { text: string; tone: "ok" | "warn" | "danger" } {
  if (op === "create") return { text: "新增", tone: "ok" };
  if (op === "delete") return { text: "删除", tone: "danger" };
  return { text: "修改", tone: "warn" };
}

export function MobileRepoGrantsCard({
  groupId,
  v1Api,
}: MobileRepoGrantsCardProps) {
  const [data, setData] = useState<RepoGrantsOverview | null>(null);
  const [loading, setLoading] = useState(Boolean(v1Api));
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    repoName: string;
    data: RepoRevokeReceipt;
  } | null>(null);

  const load = async () => {
    if (!v1Api) return;
    setLoading(true);
    setError("");
    try {
      const res = await v1Api.getGoalRepoGrants(groupId);
      setData(res);
    } catch {
      // Non-controlled or legacy team tasks may return 404; hide cleanly
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setReceipt(null);
    setConfirmRevokeId(null);
    if (!v1Api) return;
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, v1Api]);

  if (!v1Api || (!loading && (!data || data.repos.length === 0))) {
    return null;
  }

  const pendingRequests = (data?.pending_requests ?? []).filter(
    (r) => r.status === "pending",
  );

  const handleDecision = async (requestId: string, approve: boolean) => {
    if (!v1Api) return;
    tapHaptic();
    setBusyId(requestId);
    setError("");
    try {
      await v1Api.decideGoalWriteRequest(groupId, requestId, approve);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "处理写入申请失败");
    } finally {
      setBusyId(null);
    }
  };

  const handleRevoke = async (sourceId: string, repoName: string) => {
    if (!v1Api) return;
    tapHaptic();
    setBusyId(sourceId);
    setError("");
    try {
      const res = await v1Api.revokeGoalRepoWrite(groupId, sourceId);
      setConfirmRevokeId(null);
      setReceipt({ repoName, data: res });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "撤回写权限失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section
      className={extra.grantsCard}
      data-testid="mobile-repo-grants-card"
      aria-label="代码仓按仓授权与写入清单"
    >
      <div className={extra.grantsHeading}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <FolderGit2 size={15} />
          代码仓按仓授权与写入清单
        </span>
        <button
          type="button"
          className={extra.inlineBtn}
          aria-label="刷新代码仓授权"
          onClick={() => void load()}
        >
          <RefreshCw size={12} />
        </button>
      </div>

      {error && <div className={extra.errorBanner}>{error}</div>}

      {receipt && (
        <div className={extra.receiptBox} data-testid="mobile-revoke-receipt">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
            <strong>
              已撤回「{receipt.repoName}」写权限（已有改动保留）· 撤权前共{" "}
              {receipt.data.written_files.length} 条写入记录
            </strong>
            <button
              type="button"
              className={extra.inlineBtn}
              onClick={() => setReceipt(null)}
            >
              关闭
            </button>
          </div>
          {receipt.data.written_files.length === 0 ? (
            <span>撤权前该仓库尚未产生文件写入。</span>
          ) : (
            receipt.data.written_files.map((wf) => (
              <div key={wf.write_id} className={extra.writeItem}>
                <span className={extra.tag} data-tone={opLabel(wf.operation).tone}>
                  {opLabel(wf.operation).text}
                </span>
                <code>{wf.rel_path}</code>
              </div>
            ))
          )}
        </div>
      )}

      {pendingRequests.map((req) => (
        <div
          key={req.request_id}
          className={extra.escalationBox}
          data-testid={`mobile-write-req-${req.request_id}`}
        >
          <div style={{ display: "flex", alignItems: "flex-start", gap: 6 }}>
            <ShieldAlert size={16} style={{ flex: "none", marginTop: 2 }} />
            <div>
              <strong>
                已拦截只读仓「{req.source_name || req.source_id}」的写入：
                {req.rel_path}
              </strong>
              {req.reason && <div>{req.reason}</div>}
              <div style={{ opacity: 0.85, fontSize: 11.5, marginTop: 2 }}>
                批准后，本任务可修改此仓库中的其他文件（后续仍可随时单仓撤回）。
              </div>
            </div>
          </div>
          <div className={extra.chipRow}>
            <button
              type="button"
              className={extra.primarySmallBtn}
              data-testid={`mobile-approve-req-${req.request_id}`}
              disabled={busyId === req.request_id}
              onClick={() => void handleDecision(req.request_id, true)}
            >
              <Check size={13} />
              允许写入此仓库
            </button>
            <button
              type="button"
              className={extra.dangerSmallBtn}
              data-testid={`mobile-reject-req-${req.request_id}`}
              disabled={busyId === req.request_id}
              onClick={() => void handleDecision(req.request_id, false)}
            >
              <X size={13} />
              拒绝本次申请
            </button>
          </div>
        </div>
      ))}

      {(data?.repos ?? []).map((repo) => {
        const repoWrites = repo.writes ?? [];
        const canWrite =
          repo.allowed_action === "write" && !repo.revoked && !data?.goal_revoked;
        const confirming = confirmRevokeId === repo.source_id;
        return (
          <div key={repo.source_id} className={extra.repoRow}>
            <div className={extra.repoRowTop}>
              <div className={extra.chipRow}>
                <strong style={{ fontSize: 13 }}>{repo.name}</strong>
                {repo.revoked ? (
                  <span className={extra.tag} data-tone="danger">
                    已撤权
                  </span>
                ) : canWrite ? (
                  <span className={extra.tag} data-tone="brand">
                    可写
                  </span>
                ) : (
                  <span className={extra.tag}>只读</span>
                )}
                {repoWrites.length > 0 && (
                  <span style={{ fontSize: 11.5, opacity: 0.7 }}>
                    已写入 {repoWrites.length} 处
                  </span>
                )}
              </div>

              {canWrite && !confirming && (
                <button
                  type="button"
                  className={extra.dangerSmallBtn}
                  data-testid={`mobile-revoke-repo-${repo.source_id}`}
                  disabled={busyId === repo.source_id}
                  onClick={() => setConfirmRevokeId(repo.source_id)}
                >
                  <ShieldOff size={12} />
                  撤回写权限
                </button>
              )}
            </div>

            {confirming && (
              <div className={extra.escalationBox}>
                <span>
                  确认撤回「{repo.name}」的写权限？该仓会立即降级为只读，不影响其他已授权仓库。
                </span>
                <div className={extra.chipRow}>
                  <button
                    type="button"
                    className={extra.dangerSmallBtn}
                    data-testid={`mobile-confirm-revoke-${repo.source_id}`}
                    disabled={busyId === repo.source_id}
                    onClick={() => void handleRevoke(repo.source_id, repo.name)}
                  >
                    确认撤回
                  </button>
                  <button
                    type="button"
                    className={extra.inlineBtn}
                    onClick={() => setConfirmRevokeId(null)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {repoWrites.map((w) => {
              const badge = opLabel(w.operation);
              return (
                <div key={w.write_id} className={extra.writeItem}>
                  <span className={extra.tag} data-tone={badge.tone}>
                    {badge.text}
                  </span>
                  <code>{w.rel_path}</code>
                  <span style={{ fontSize: 11, opacity: 0.6 }}>
                    {(w.after_sha256 || w.before_sha256 || "").slice(0, 8)}
                  </span>
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}
