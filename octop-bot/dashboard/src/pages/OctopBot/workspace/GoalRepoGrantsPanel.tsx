import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Button, Popconfirm, Space, Spin, Tag, Typography } from "antd";
import {
  Check,
  FileCode2,
  FolderGit2,
  ShieldAlert,
  ShieldOff,
  X,
} from "lucide-react";
import {
  goalRepoGrantsApi,
  type RepoGrantsOverview,
  type RepoRevokeReceipt,
} from "../../../api/modules/octopBot/controlledGoals";
import { apiErrorMessage } from "../../../utils/apiError";
import { message } from "../../../utils/antdMessage";

interface Props {
  groupId: string;
  isOwner: boolean;
  canDecide: boolean;
  goalRevoked: boolean;
}

const OP_COLOR: Record<string, string> = {
  create: "green",
  update: "blue",
  delete: "red",
};

export function GoalRepoGrantsPanel({
  groupId,
  isOwner,
  canDecide,
  goalRevoked,
}: Props) {
  const { t } = useTranslation();
  const [data, setData] = useState<RepoGrantsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{
    repoName: string;
    data: RepoRevokeReceipt;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const overview = await goalRepoGrantsApi.list(groupId);
      setData(overview);
    } catch (err) {
      setError(
        apiErrorMessage(
          err,
          t("controlledGoal.repoGrantsLoadFailed", "加载代码仓授权状态失败"),
          t,
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [groupId, t]);

  useEffect(() => {
    void load();
  }, [load, goalRevoked]);

  const handleRevokeWrite = async (sourceId: string, repoName: string) => {
    setBusyId(`revoke:${sourceId}`);
    try {
      const res = await goalRepoGrantsApi.revokeWrite(groupId, sourceId, false);
      setReceipt({ repoName, data: res });
      message.success(
        t("controlledGoal.repoWriteRevokedToast", "已撤回该代码仓写权限"),
      );
      await load();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("controlledGoal.repoWriteRevokeFailed", "撤回写权限失败"),
          t,
        ),
      );
    } finally {
      setBusyId(null);
    }
  };

  const handleDecideRequest = async (requestId: string, approve: boolean) => {
    setBusyId(`req:${requestId}`);
    try {
      await goalRepoGrantsApi.decideWriteRequest(groupId, requestId, approve);
      message.success(
        approve
          ? t(
              "controlledGoal.writeRequestApprovedToast",
              "已批准该代码仓写权限",
            )
          : t("controlledGoal.writeRequestRejectedToast", "已拒绝该写入申请"),
      );
      await load();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("controlledGoal.writeRequestActionFailed", "处理写入申请失败"),
          t,
        ),
      );
    } finally {
      setBusyId(null);
    }
  };

  const opLabel = (op: string) => {
    if (op === "create") return t("controlledGoal.writeOpCreate", "新增");
    if (op === "delete") return t("controlledGoal.writeOpDelete", "删除");
    return t("controlledGoal.writeOpUpdate", "修改");
  };

  if (loading && !data) {
    return (
      <div style={{ padding: 12 }}>
        <Spin size="small" />
      </div>
    );
  }

  if (error) {
    return (
      <Alert
        type="warning"
        showIcon
        message={error}
        action={
          <Button size="small" onClick={() => void load()}>
            {t("common.retry", "重试")}
          </Button>
        }
      />
    );
  }

  if (
    !data ||
    (data.repos.length === 0 && data.pending_requests.length === 0)
  ) {
    return null;
  }

  const effectiveRevoked = goalRevoked || data.goal_revoked;
  const pendingRequests = data.pending_requests.filter(
    (r) => r.status === "pending",
  );

  return (
    <div
      data-testid="goal-repo-grants-panel"
      style={{
        marginBlock: 16,
        padding: "12px 14px",
        borderRadius: 10,
        border: "1px solid var(--fn-border-primary)",
        background: "var(--fn-bg-secondary)",
        display: "flex",
        flexDirection: "column",
        gap: 10,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Space size={6}>
          <FolderGit2 size={15} />
          <Typography.Text strong style={{ fontSize: 13.5 }}>
            {t("controlledGoal.repoGrantsHeading", "代码仓按仓授权与写入清单")}
          </Typography.Text>
        </Space>
      </div>

      {receipt && (
        <Alert
          type="info"
          showIcon
          closable
          onClose={() => setReceipt(null)}
          data-testid="repo-revoke-receipt"
          message={t("controlledGoal.repoRevokeReceiptTitle", {
            repo: receipt.repoName,
            count: receipt.data.written_files.length,
            defaultValue: `已撤回「${receipt.repoName}」的写权限，已有改动保留 · 撤权前有 ${receipt.data.written_files.length} 条写入记录`,
          })}
          description={
            receipt.data.written_files.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {receipt.data.written_files.map((item) => (
                  <Typography.Text
                    key={item.write_id}
                    code
                    style={{ fontSize: 12 }}
                  >
                    [{opLabel(item.operation)}] {item.rel_path}
                  </Typography.Text>
                ))}
              </div>
            ) : (
              t(
                "controlledGoal.repoRevokeReceiptEmpty",
                "撤权前该仓库尚未产生实际文件写入。",
              )
            )
          }
        />
      )}

      {pendingRequests.length > 0 && (
        <div
          data-testid="repo-write-requests-box"
          style={{ display: "flex", flexDirection: "column", gap: 8 }}
        >
          {pendingRequests.map((req) => (
            <Alert
              key={req.request_id}
              type="warning"
              showIcon
              icon={<ShieldAlert size={15} />}
              message={t("controlledGoal.writeRequestIntercepted", {
                repo: req.source_name || req.source_id,
                path: req.rel_path,
                defaultValue: `已拦截只读仓「${
                  req.source_name || req.source_id
                }」的写入：${req.rel_path}`,
              })}
              description={
                <div
                  style={{ display: "flex", flexDirection: "column", gap: 2 }}
                >
                  {req.reason && <span>{req.reason}</span>}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t(
                      "controlledGoal.writeRequestScopeHint",
                      "批准后，本任务可修改此仓库中的其他文件（后续仍可随时单仓撤回）。",
                    )}
                  </Typography.Text>
                </div>
              }
              action={
                canDecide && !effectiveRevoked ? (
                  <Space size={6}>
                    <Button
                      size="small"
                      type="primary"
                      icon={<Check size={12} />}
                      loading={busyId === `req:${req.request_id}`}
                      data-testid={`approve-write-req-${req.request_id}`}
                      onClick={() =>
                        void handleDecideRequest(req.request_id, true)
                      }
                    >
                      {t("controlledGoal.approveRepoWrite", "允许写入此仓库")}
                    </Button>
                    <Button
                      size="small"
                      danger
                      icon={<X size={12} />}
                      loading={busyId === `req:${req.request_id}`}
                      data-testid={`reject-write-req-${req.request_id}`}
                      onClick={() =>
                        void handleDecideRequest(req.request_id, false)
                      }
                    >
                      {t("controlledGoal.rejectRepoWrite", "拒绝本次申请")}
                    </Button>
                  </Space>
                ) : null
              }
            />
          ))}
        </div>
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {data.repos.map((repo) => {
          const isWritable =
            !effectiveRevoked &&
            !repo.revoked &&
            repo.allowed_action === "write";
          return (
            <div
              key={repo.source_id}
              data-testid={`repo-grant-card-${repo.source_id}`}
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                border: "1px solid var(--fn-border-primary)",
                background: "var(--fn-bg-primary)",
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  flexWrap: "wrap",
                }}
              >
                <Space size={6} wrap>
                  <Typography.Text strong style={{ fontSize: 13 }}>
                    {repo.name || repo.source_id}
                  </Typography.Text>
                  <Tag
                    color={
                      effectiveRevoked || repo.revoked
                        ? "red"
                        : isWritable
                        ? "blue"
                        : "default"
                    }
                    style={{ marginInlineEnd: 0 }}
                  >
                    {effectiveRevoked || repo.revoked
                      ? t("controlledGoal.repoPermRevoked", "已撤权")
                      : isWritable
                      ? t("controlledGoal.repoPermWrite", "可写")
                      : t("controlledGoal.repoPermRead", "只读")}
                  </Tag>
                  {repo.write_count > 0 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      {t("controlledGoal.repoWriteCount", {
                        count: repo.write_count,
                        defaultValue: `已写入 ${repo.write_count} 处`,
                      })}
                    </Typography.Text>
                  )}
                </Space>

                {isOwner && isWritable && (
                  <Popconfirm
                    title={t("controlledGoal.confirmRevokeRepoWrite", {
                      name: repo.name || repo.source_id,
                      defaultValue: `撤回「${
                        repo.name || repo.source_id
                      }」的写权限？`,
                    })}
                    description={t(
                      "controlledGoal.confirmRevokeRepoWriteHint",
                      "撤回后该仓立即降级为只读，不影响其他已授权仓库，并会列明已写入的文件清单。",
                    )}
                    okButtonProps={{ danger: true }}
                    okText={t("controlledGoal.confirm", "确认")}
                    cancelText={t("controlledGoal.cancel", "取消")}
                    onConfirm={() =>
                      void handleRevokeWrite(
                        repo.source_id,
                        repo.name || repo.source_id,
                      )
                    }
                  >
                    <Button
                      size="small"
                      danger
                      type="text"
                      icon={<ShieldOff size={13} />}
                      loading={busyId === `revoke:${repo.source_id}`}
                      data-testid={`revoke-repo-write-${repo.source_id}`}
                    >
                      {t("controlledGoal.revokeRepoWrite", "撤回写权限")}
                    </Button>
                  </Popconfirm>
                )}
              </div>

              {repo.writes.length > 0 && (
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 4,
                    paddingTop: 4,
                    borderTop: "1px dashed var(--fn-border-primary)",
                  }}
                >
                  {repo.writes.map((w) => (
                    <div
                      key={w.write_id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        fontSize: 12,
                      }}
                    >
                      <FileCode2 size={12} style={{ opacity: 0.65 }} />
                      <Tag
                        color={OP_COLOR[w.operation] ?? "default"}
                        style={{
                          marginInlineEnd: 0,
                          fontSize: 11,
                          lineHeight: "16px",
                        }}
                      >
                        {opLabel(w.operation)}
                      </Tag>
                      <Typography.Text
                        code
                        ellipsis
                        style={{ fontSize: 12, flex: 1, minWidth: 0 }}
                      >
                        {w.rel_path}
                      </Typography.Text>
                      {w.after_sha256 && (
                        <Typography.Text
                          type="secondary"
                          style={{ fontSize: 11, flexShrink: 0 }}
                        >
                          {w.after_sha256.slice(0, 8)}
                        </Typography.Text>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
