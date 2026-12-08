import { Alert, AutoComplete, Button, Checkbox, Input, Space } from "antd";
import { Folder, GitBranch, RefreshCw, Server } from "lucide-react";
import type {
  AiTeamCodeSource,
  AiTeamCodeSourceProbeResult,
  AiTeamCodeSourceType,
} from "../../../../api/modules/octopBot";
import RootDirSelect from "../../../Experts/components/RootDirSelect";
import styles from "../CodeSourcePicker.module.less";

export interface CodeSourceFormFieldsProps {
  editing: AiTeamCodeSource | null;
  desktop: boolean;
  canLocalDir: boolean;
  canServerDir: boolean;
  sourceType: AiTeamCodeSourceType;
  onSelectSourceType: (nextType: AiTeamCodeSourceType) => void;
  location: string;
  onLocationChange: (nextLocation: string) => void;
  onServerDirSelect: (nextPath: string) => void;
  credential: string;
  onCredentialChange: (nextCredential: string) => void;
  clearCredential: boolean;
  onClearCredentialChange: (checked: boolean) => void;
  probing: boolean;
  onProbe: () => void;
  pickingNative: boolean;
  onPickNativeFolder: () => void;
  browseRoots: string[];
  probeResult: AiTeamCodeSourceProbeResult | null;
  name: string;
  onNameChange: (nextName: string) => void;
  defaultBranch: string;
  onDefaultBranchChange: (nextBranch: string) => void;
  branchOptions: Array<{ value: string; label: string }>;
  subdirectory: string;
  onSubdirectoryChange: (nextSubdirectory: string) => void;
}

export function CodeSourceFormFields({
  editing,
  desktop,
  canLocalDir,
  canServerDir,
  sourceType,
  onSelectSourceType,
  location,
  onLocationChange,
  onServerDirSelect,
  credential,
  onCredentialChange,
  clearCredential,
  onClearCredentialChange,
  probing,
  onProbe,
  pickingNative,
  onPickNativeFolder,
  browseRoots,
  probeResult,
  name,
  onNameChange,
  defaultBranch,
  onDefaultBranchChange,
  branchOptions,
  subdirectory,
  onSubdirectoryChange,
}: CodeSourceFormFieldsProps) {
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={14}>
      <Alert
        type="info"
        showIcon
        message="当前任务仅会读取代码结构和所选分支，用于分析并生成修改建议；不会修改仓库、提交代码或推送分支。"
      />

      {!editing && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
            代码来源
          </div>
          <div
            className={styles.typeGrid}
            role="radiogroup"
            aria-label="代码来源类型"
          >
            <button
              type="button"
              role="radio"
              aria-checked={sourceType === "git"}
              className={`${styles.typeCard} ${
                sourceType === "git" ? styles.typeCardActive : ""
              }`}
              onClick={() => onSelectSourceType("git")}
            >
              <span className={styles.typeCardTitle}>
                <GitBranch size={14} /> Git 仓库
              </span>
              <span className={styles.typeCardDesc}>
                团队多人网页协作首选，支持自动获取分支
              </span>
            </button>

            {canLocalDir && (
              <button
                type="button"
                role="radio"
                aria-checked={sourceType === "local_dir"}
                className={`${styles.typeCard} ${
                  sourceType === "local_dir" ? styles.typeCardActive : ""
                }`}
                onClick={() => onSelectSourceType("local_dir")}
              >
                <span className={styles.typeCardTitle}>
                  <Folder size={14} /> 当前电脑目录
                </span>
                <span className={styles.typeCardDesc}>
                  选择这台电脑上的代码，仅当前设备可用
                </span>
              </button>
            )}

            {canServerDir && (
              <button
                type="button"
                role="radio"
                aria-checked={sourceType === "server_dir"}
                className={`${styles.typeCard} ${
                  sourceType === "server_dir" ? styles.typeCardActive : ""
                }`}
                onClick={() => onSelectSourceType("server_dir")}
              >
                <span className={styles.typeCardTitle}>
                  <Server size={14} /> Oteam 服务器目录
                </span>
                <span className={styles.typeCardDesc}>
                  仅管理员可配置，成员只看到项目名称
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {sourceType === "git" ? (
        <>
          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
              Git 仓库地址
            </div>
            <Space.Compact style={{ width: "100%" }}>
              <Input
                placeholder="https://github.com/org/repo.git 或 git@host:org/repo.git"
                value={location}
                onChange={(e) => onLocationChange(e.target.value)}
              />
              <Button
                icon={<RefreshCw size={13} />}
                loading={probing}
                onClick={onProbe}
              >
                验证仓库
              </Button>
            </Space.Compact>
            <div
              style={{
                fontSize: 11.5,
                color: "var(--fn-text-tertiary)",
                marginTop: 4,
              }}
            >
              请不要在地址里直接写入账号、密码或访问令牌。
            </div>
          </div>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
              私有 HTTPS 仓库访问令牌（选填）
            </div>
            <Input.Password
              placeholder={
                editing?.has_credential
                  ? "已保存访问令牌；留空表示不更换"
                  : "粘贴 Git 服务生成的访问令牌"
              }
              disabled={clearCredential}
              value={credential}
              onChange={(e) => onCredentialChange(e.target.value)}
            />
            <div
              style={{
                fontSize: 11.5,
                color: "var(--fn-text-tertiary)",
                marginTop: 4,
              }}
            >
              仅用于读取此仓库。SSH 地址使用运行环境已配置的 SSH
              密钥，此处令牌不生效。
            </div>
            {editing?.has_credential && (
              <div style={{ marginTop: 6 }}>
                <Checkbox
                  checked={clearCredential}
                  onChange={(e) => onClearCredentialChange(e.target.checked)}
                >
                  清除已保存的访问令牌
                </Checkbox>
              </div>
            )}
          </div>
        </>
      ) : (
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            {sourceType === "server_dir"
              ? "选择 Oteam 服务器目录"
              : "选择当前电脑的代码文件夹"}
          </div>
          {sourceType === "local_dir" && desktop ? (
            <Space direction="vertical" style={{ width: "100%" }} size={6}>
              <Space.Compact style={{ width: "100%" }}>
                <Input
                  readOnly
                  placeholder="点击右侧按钮打开系统文件夹窗口"
                  value={location}
                />
                <Button
                  type="primary"
                  ghost
                  icon={<Folder size={14} />}
                  loading={pickingNative}
                  onClick={onPickNativeFolder}
                >
                  选择文件夹
                </Button>
              </Space.Compact>
              {location && (
                <Button
                  size="small"
                  icon={<RefreshCw size={12} />}
                  loading={probing}
                  onClick={onProbe}
                >
                  重新检测目录与分支
                </Button>
              )}
            </Space>
          ) : (
            <Space direction="vertical" style={{ width: "100%" }} size={6}>
              <RootDirSelect
                value={location || undefined}
                treeRoots={browseRoots}
                manage={false}
                placeholder="浏览并选择 Oteam 服务器上的代码文件夹"
                onChange={onServerDirSelect}
              />
              <div style={{ display: "flex", gap: 6 }}>
                <Input
                  size="small"
                  placeholder="也可粘贴服务器目录路径后点右侧检测"
                  value={location}
                  onChange={(e) => onLocationChange(e.target.value)}
                />
                <Button
                  size="small"
                  icon={<RefreshCw size={12} />}
                  loading={probing}
                  onClick={onProbe}
                >
                  检测目录
                </Button>
              </div>
            </Space>
          )}
        </div>
      )}

      {probeResult && (
        <div
          className={`${styles.probeBox} ${
            probeResult.ok ? styles.probeOk : styles.probeErr
          }`}
          data-testid="code-source-probe-result"
        >
          <div style={{ fontWeight: 600 }}>{probeResult.message}</div>
          {probeResult.head_commit && (
            <div style={{ fontSize: 11.5, opacity: 0.8 }}>
              当前基线提交：{probeResult.head_commit}
            </div>
          )}
          {probeResult.top_entries.length > 0 && (
            <div className={styles.topEntries}>
              {probeResult.top_entries.slice(0, 8).map((entry) => (
                <span key={entry} className={styles.entryPill}>
                  {entry}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
          项目名称（可选）
        </div>
        <Input
          placeholder="留空自动按仓库或文件夹名生成，如：会员积分后端"
          value={name}
          onChange={(e) => onNameChange(e.target.value)}
          maxLength={80}
        />
      </div>

      {(sourceType === "git" ||
        probeResult?.is_git_repo ||
        Boolean(defaultBranch)) && (
        <div>
          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
            默认分析分支（可选）
          </div>
          <AutoComplete
            style={{ width: "100%" }}
            value={defaultBranch}
            options={branchOptions}
            onChange={(val) => onDefaultBranchChange(val)}
            placeholder="如 main、develop；点「验证仓库」可自动获取"
          />
        </div>
      )}

      <div>
        <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>
          分析范围（子目录，可选）
        </div>
        <Input
          placeholder="大仓库可缩小范围，例如：octop-bot 或 apps/web"
          value={subdirectory}
          onChange={(e) => onSubdirectoryChange(e.target.value)}
          maxLength={240}
        />
      </div>
    </Space>
  );
}
