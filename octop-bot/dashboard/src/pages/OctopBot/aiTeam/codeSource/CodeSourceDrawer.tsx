import { useCallback, useEffect, useMemo, useState } from "react";
import { Button, Drawer, Popconfirm, Space } from "antd";
import { Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  aiTeamApi,
  type AiTeamCodeSource,
  type AiTeamCodeSourceCapabilities,
  type AiTeamCodeSourceProbeResult,
  type AiTeamCodeSourceType,
} from "../../../../api/modules/octopBot";
import { useIsMobile } from "../../../../hooks/useIsMobile";
import {
  getDesktopBridge,
  isDesktopShell,
} from "../../../../utils/desktopBridge";
import { fetchFilesystemDefaults } from "../../../Experts/components/agentBackendForm";
import { HOST_FS_ROOT } from "../../../Experts/components/rootDirTree";
import type { ToastFn } from "../../TeamAndRoleModals";
import styles from "../CodeSourcePicker.module.less";
import { CodeSourceFormFields } from "./CodeSourceFormFields";
import {
  buildFailedProbeResult,
  formatProbeBranchOptions,
} from "./codeSourceHelpers";

export interface CodeSourceDrawerProps {
  open: boolean;
  editing: AiTeamCodeSource | null;
  activeTeamId?: string | null;
  capabilities: AiTeamCodeSourceCapabilities;
  onClose: () => void;
  onSaved: (saved: AiTeamCodeSource) => void;
  onDeleted?: (sourceId: string) => void;
  toast: ToastFn;
}

/* ── Slide-out Drawer: Create / Edit Reusable Team Code Project ─────────── */

export function CodeSourceDrawer({
  open,
  editing,
  activeTeamId,
  capabilities,
  onClose,
  onSaved,
  onDeleted,
  toast,
}: CodeSourceDrawerProps) {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const desktop = isDesktopShell();
  const canLocalDir = desktop;
  const canServerDir = capabilities.can_browse_server_dir;

  const defaultSourceType: AiTeamCodeSourceType = desktop ? "local_dir" : "git";

  const [sourceType, setSourceType] =
    useState<AiTeamCodeSourceType>(defaultSourceType);
  const [name, setName] = useState("");
  const [location, setLocation] = useState("");
  const [defaultBranch, setDefaultBranch] = useState("");
  const [subdirectory, setSubdirectory] = useState("");
  const [credential, setCredential] = useState("");
  const [clearCredential, setClearCredential] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probeResult, setProbeResult] =
    useState<AiTeamCodeSourceProbeResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [browseRoots, setBrowseRoots] = useState<string[]>([HOST_FS_ROOT]);
  const [pickingNative, setPickingNative] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setSourceType(editing.source_type);
      setName(editing.name);
      setLocation(editing.location || "");
      setDefaultBranch(editing.default_branch || "");
      setSubdirectory(editing.subdirectory || "");
      setCredential("");
      setClearCredential(false);
      setProbeResult(null);
    } else {
      setSourceType(defaultSourceType);
      setName("");
      setLocation("");
      setDefaultBranch("");
      setSubdirectory("");
      setCredential("");
      setClearCredential(false);
      setProbeResult(null);
    }
  }, [open, editing, defaultSourceType]);

  useEffect(() => {
    if (!open || sourceType !== "server_dir") return;
    let cancelled = false;
    fetchFilesystemDefaults()
      .then((defaults) => {
        if (cancelled) return;
        const roots = defaults.browse_roots?.length
          ? defaults.browse_roots
          : [defaults.tree_root || HOST_FS_ROOT];
        setBrowseRoots(roots);
      })
      .catch(() => {
        if (!cancelled) setBrowseRoots([HOST_FS_ROOT]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, sourceType]);

  const runProbe = useCallback(
    async (override?: {
      location?: string;
      type?: AiTeamCodeSourceType;
      sub?: string;
    }) => {
      const targetType = override?.type ?? sourceType;
      const targetLoc = (override?.location ?? location).trim();
      const targetSub = (override?.sub ?? subdirectory).trim();
      if (!targetLoc && !editing) {
        toast(
          targetType === "git"
            ? t("aiTeamCode.enterGitUrlFirst", "请先填写 Git 仓库地址")
            : t("aiTeamCode.selectDirFirst", "请先选择项目代码文件夹"),
          "warn",
        );
        return;
      }
      setProbing(true);
      try {
        const res = await aiTeamApi.probeCodeSource({
          source_id: editing && !targetLoc ? editing.source_id : undefined,
          source_type: targetType,
          location: targetLoc,
          subdirectory: targetSub,
          credential: targetType === "git" ? credential.trim() : "",
        });
        setProbeResult(res);
        if (res.ok) {
          if (!name.trim() && res.suggested_name) {
            setName(res.suggested_name);
          }
          if (!defaultBranch.trim() && res.default_branch) {
            setDefaultBranch(res.default_branch);
          }
        }
      } catch (err) {
        setProbeResult(buildFailedProbeResult(targetType, err));
      } finally {
        setProbing(false);
      }
    },
    [
      sourceType,
      location,
      subdirectory,
      editing,
      credential,
      name,
      defaultBranch,
      t,
      toast,
    ],
  );

  const handleNativeFolderPick = async () => {
    const bridge = getDesktopBridge();
    if (!bridge?.openDirectoryPicker) return;
    setPickingNative(true);
    try {
      const picked = await bridge.openDirectoryPicker();
      if (picked) {
        setLocation(picked);
        setProbeResult(null);
        void runProbe({ location: picked, type: "local_dir" });
      }
    } catch (err) {
      toast(
        err instanceof Error ? err.message : "打开系统文件夹选择器失败",
        "error",
      );
    } finally {
      setPickingNative(false);
    }
  };

  const handleSave = async () => {
    const cleanLoc = location.trim();
    if (!cleanLoc && !editing) {
      toast(
        sourceType === "git"
          ? t("aiTeamCode.enterGitUrlFirst", "请先填写 Git 仓库地址")
          : t("aiTeamCode.selectDirFirst", "请先选择项目代码文件夹"),
        "warn",
      );
      return;
    }
    setSaving(true);
    try {
      let saved: AiTeamCodeSource;
      if (editing) {
        saved = await aiTeamApi.updateCodeSource(editing.source_id, {
          name: name.trim() || undefined,
          location: cleanLoc || undefined,
          default_branch: defaultBranch.trim(),
          subdirectory: subdirectory.trim(),
          credential:
            sourceType === "git" && credential.trim()
              ? credential.trim()
              : undefined,
          clear_credential: sourceType === "git" ? clearCredential : false,
        });
        toast(`已更新代码项目「${saved.name}」`, "success");
      } else {
        saved = await aiTeamApi.createCodeSource({
          name: name.trim(),
          source_type: sourceType,
          location: cleanLoc,
          default_branch: defaultBranch.trim(),
          subdirectory: subdirectory.trim(),
          credential: sourceType === "git" ? credential.trim() : "",
          team_id: activeTeamId || undefined,
        });
        toast(`已添加代码项目「${saved.name}」，下次发任务可直接选`, "success");
      }
      onSaved(saved);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存代码项目失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editing) return;
    setDeleting(true);
    try {
      await aiTeamApi.deleteCodeSource(editing.source_id);
      toast(`已删除代码项目「${editing.name}」`, "success");
      onDeleted?.(editing.source_id);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除失败", "error");
    } finally {
      setDeleting(false);
    }
  };

  const branchOptions = useMemo(
    () => formatProbeBranchOptions(probeResult),
    [probeResult],
  );

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={mobile ? "100%" : 460}
      zIndex={1060}
      destroyOnClose={false}
      title={
        editing
          ? t("aiTeamCode.editDrawerTitle", "编辑代码项目")
          : t("aiTeamCode.createDrawerTitle", "添加代码项目")
      }
      footer={
        <div
          className={styles.drawerFooter}
          style={mobile ? { flexWrap: "wrap" } : undefined}
        >
          <div>
            {editing && editing.can_manage && (
              <Popconfirm
                title={`确定删除「${editing.name}」？`}
                description="不会删除实际代码文件，已创建任务的历史记录也会保留。"
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                onConfirm={() => void handleDelete()}
              >
                <Button danger icon={<Trash2 size={14} />} loading={deleting}>
                  删除
                </Button>
              </Popconfirm>
            )}
          </div>
          <Space>
            <Button onClick={onClose} disabled={saving || deleting}>
              取消
            </Button>
            <Button
              type="primary"
              loading={saving}
              disabled={deleting}
              onClick={() => void handleSave()}
            >
              {editing ? "保存修改" : "添加并关联"}
            </Button>
          </Space>
        </div>
      }
    >
      <CodeSourceFormFields
        editing={editing}
        desktop={desktop}
        canLocalDir={canLocalDir}
        canServerDir={canServerDir}
        sourceType={sourceType}
        onSelectSourceType={(nextType) => {
          setSourceType(nextType);
          setLocation("");
          setProbeResult(null);
        }}
        location={location}
        onLocationChange={(nextLoc) => {
          setLocation(nextLoc);
          setProbeResult(null);
        }}
        onServerDirSelect={(nextPath) => {
          setLocation(nextPath);
          setProbeResult(null);
          void runProbe({ location: nextPath, type: sourceType });
        }}
        credential={credential}
        onCredentialChange={setCredential}
        clearCredential={clearCredential}
        onClearCredentialChange={(checked) => {
          setClearCredential(checked);
          if (checked) setCredential("");
        }}
        probing={probing}
        onProbe={() => void runProbe()}
        pickingNative={pickingNative}
        onPickNativeFolder={() => void handleNativeFolderPick()}
        browseRoots={browseRoots}
        probeResult={probeResult}
        name={name}
        onNameChange={setName}
        defaultBranch={defaultBranch}
        onDefaultBranchChange={setDefaultBranch}
        branchOptions={branchOptions}
        subdirectory={subdirectory}
        onSubdirectoryChange={setSubdirectory}
      />
    </Drawer>
  );
}
