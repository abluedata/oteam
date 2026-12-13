import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Button,
  Collapse,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Typography,
} from "antd";
import { FolderOpen } from "lucide-react";
import { acpApi } from "../../api/modules/acp";
import { executionEngineApi } from "../../api/modules/executionEngine";
import { managedAgentsApi } from "../../api/modules/managedAgents";
import { octopAgentsApi } from "../../api/modules/octopAgents";
import type { StandaloneWorkspaceItem } from "../../api/modules/workspaces";
import { apiErrorMessage } from "../../utils/apiError";
import { message } from "../../utils/antdMessage";

const DEFAULT_ENGINE_VALUE = "__default__";

interface FormValues {
  workspaceId: string;
  name: string;
  engine?: string;
}

interface Props {
  open: boolean;
  workspaces: StandaloneWorkspaceItem[];
  workspacesLoading: boolean;
  workspacesError: string;
  initialWorkspaceId?: string | null;
  onRetryWorkspaces: () => void;
  onClose: () => void;
  onOpenWorkspaces: () => void;
  onCreated: (agentId: string) => void | Promise<void>;
}

export function CreateWorkspaceAgentModal({
  open,
  workspaces,
  workspacesLoading,
  workspacesError,
  initialWorkspaceId,
  onRetryWorkspaces,
  onClose,
  onOpenWorkspaces,
  onCreated,
}: Props) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [form] = Form.useForm<FormValues>();
  const [submitting, setSubmitting] = useState(false);
  const [nameTouched, setNameTouched] = useState(false);
  const [defaultEngineLabel, setDefaultEngineLabel] = useState("");
  const [enabledRunners, setEnabledRunners] = useState<string[]>([]);

  const availableWorkspaces = useMemo(
    () => workspaces.filter((ws) => ws.exists),
    [workspaces],
  );

  const preferredWorkspace = useMemo(() => {
    if (initialWorkspaceId) {
      const hit = availableWorkspaces.find(
        (ws) => ws.id === initialWorkspaceId,
      );
      if (hit) return hit;
    }
    return (
      availableWorkspaces.find((ws) => ws.id !== "default") ??
      availableWorkspaces[0]
    );
  }, [availableWorkspaces, initialWorkspaceId]);
  const preferredWorkspaceId = preferredWorkspace?.id ?? "";
  const preferredWorkspaceName = preferredWorkspace?.name ?? "";

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setNameTouched(false);
    const suffix = tRef.current(
      "workspaceSessions.createNameSuffix",
      "执行智能体",
    );
    form.setFieldsValue({
      workspaceId: preferredWorkspaceId,
      name: preferredWorkspaceName
        ? `${preferredWorkspaceName} ${suffix}`
        : suffix,
      engine: DEFAULT_ENGINE_VALUE,
    });

    void Promise.allSettled([
      executionEngineApi.get(),
      acpApi.getGlobalRunners(),
    ]).then(([engineRes, acpRes]) => {
      if (cancelled) return;
      if (engineRes.status === "fulfilled") {
        setDefaultEngineLabel(engineRes.value.label || "");
      }
      if (acpRes.status === "fulfilled") {
        const runners = Object.entries(acpRes.value.runners ?? {})
          .filter(([, cfg]) => Boolean(cfg?.enabled))
          .map(([key]) => key);
        setEnabledRunners(runners);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [form, open, preferredWorkspaceId, preferredWorkspaceName]);

  const handleWorkspaceChange = (nextWorkspaceId: string) => {
    if (nameTouched) return;
    const ws = availableWorkspaces.find((item) => item.id === nextWorkspaceId);
    const suffix = tRef.current(
      "workspaceSessions.createNameSuffix",
      "执行智能体",
    );
    form.setFieldValue("name", ws ? `${ws.name} ${suffix}` : suffix);
  };

  const handleSubmit = async () => {
    let values: FormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const targetWorkspace = availableWorkspaces.find(
      (ws) => ws.id === values.workspaceId,
    );
    if (!targetWorkspace) {
      message.warning(
        t("workspaceSessions.createSelectWorkspace", "请选择一个工作区"),
      );
      return;
    }
    const name = values.name.trim();
    const chosenEngine = values.engine || DEFAULT_ENGINE_VALUE;
    setSubmitting(true);
    try {
      const created =
        chosenEngine !== DEFAULT_ENGINE_VALUE
          ? await managedAgentsApi.create({
              name,
              runner: chosenEngine,
              workspace_dir: targetWorkspace.root_path,
            })
          : await octopAgentsApi.createWorkspaceAgent({
              name,
              workspace_dir: targetWorkspace.root_path,
            });
      await onCreated(created.agent_id);
      message.success(
        t("workspaceSessions.createdToast", {
          name,
          defaultValue: `已新建并启动 ${name}`,
        }),
      );
      onClose();
    } catch (err) {
      message.error(
        apiErrorMessage(
          err,
          t("workspaceSessions.createFailed", "新建工作区智能体失败"),
          t,
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const engineOptions = useMemo(
    () => [
      {
        value: DEFAULT_ENGINE_VALUE,
        label: defaultEngineLabel
          ? t("workspaceSessions.createEngineCurrentWithLabel", {
              label: defaultEngineLabel,
              defaultValue: `使用默认引擎（${defaultEngineLabel}）`,
            })
          : t("workspaceSessions.createEngineCurrent", "使用默认引擎"),
      },
      ...enabledRunners.map((runner) => ({
        value: runner,
        label: runner,
      })),
    ],
    [defaultEngineLabel, enabledRunners, t],
  );

  return (
    <Modal
      open={open}
      title={t("workspaceSessions.createModalTitle", "新建工作区智能体")}
      okText={t("workspaceSessions.createConfirm", "新建并启动")}
      cancelText={t("common.cancel", "取消")}
      confirmLoading={submitting}
      okButtonProps={{
        disabled: workspacesLoading || availableWorkspaces.length === 0,
      }}
      onOk={() => void handleSubmit()}
      onCancel={onClose}
      destroyOnClose
    >
      {workspacesLoading && availableWorkspaces.length === 0 ? (
        <div style={{ padding: 24, textAlign: "center" }}>
          <Space direction="vertical" size={8}>
            <Spin size="small" />
            <Typography.Text type="secondary">
              {t("workspaceSessions.loadingWorkspaces", "正在加载工作区…")}
            </Typography.Text>
          </Space>
        </div>
      ) : workspacesError && availableWorkspaces.length === 0 ? (
        <Alert
          type="error"
          showIcon
          message={workspacesError}
          action={
            <Button size="small" onClick={onRetryWorkspaces}>
              {t("common.retry", "重试")}
            </Button>
          }
        />
      ) : availableWorkspaces.length === 0 ? (
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          <Typography.Text type="secondary">
            {t(
              "workspaceSessions.createNoWorkspaceHint",
              "还没有可用的本地工作区，请先添加一个项目目录。",
            )}
          </Typography.Text>
          <Button
            type="primary"
            icon={<FolderOpen size={14} />}
            onClick={() => {
              onClose();
              onOpenWorkspaces();
            }}
          >
            {t("workspaceSessions.addWorkspace", "添加工作区")}
          </Button>
        </Space>
      ) : (
        <Form form={form} layout="vertical" requiredMark={false}>
          <Form.Item
            name="workspaceId"
            label={t("workspaceSessions.createWorkspaceLabel", "工作区")}
            rules={[
              {
                required: true,
                message: t(
                  "workspaceSessions.createSelectWorkspace",
                  "请选择一个工作区",
                ),
              },
            ]}
          >
            <Select
              onChange={handleWorkspaceChange}
              options={availableWorkspaces.map((ws) => ({
                value: ws.id,
                label: ws.branch
                  ? `${ws.name} · ${ws.branch} (${ws.display_path})`
                  : `${ws.name} (${ws.display_path})`,
              }))}
            />
          </Form.Item>

          <Form.Item
            name="name"
            label={t("workspaceSessions.createNameLabel", "智能体名称")}
            extra={t(
              "workspaceSessions.createLaunchHint",
              "启动后将自动打开对话",
            )}
            rules={[
              {
                required: true,
                whitespace: true,
                message: t(
                  "workspaceSessions.createNameRequired",
                  "请输入智能体名称",
                ),
              },
            ]}
          >
            <Input
              maxLength={60}
              onChange={() => setNameTouched(true)}
              placeholder={t(
                "workspaceSessions.createNamePlaceholder",
                "例如：ai-team 执行智能体",
              )}
            />
          </Form.Item>

          <Collapse
            ghost
            size="small"
            items={[
              {
                key: "advanced",
                label: t("workspaceSessions.createAdvanced", "高级选项"),
                children: (
                  <Form.Item
                    name="engine"
                    label={t("workspaceSessions.createEngineLabel", "执行引擎")}
                    style={{ marginBottom: 0 }}
                  >
                    <Select options={engineOptions} />
                  </Form.Item>
                ),
              },
            ]}
          />
        </Form>
      )}
    </Modal>
  );
}
