import { Capacitor, registerPlugin } from "@capacitor/core";
import { useState } from "react";
import {
  Eye,
  KeyRound,
  Link2,
  LogIn,
  ShieldCheck,
  Smartphone,
  User,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  DEFAULT_SERVER_URL,
  parseInviteInput,
  relayOrigin,
} from "../storage/serverConfig";
import { OteamLogoMark } from "./OteamLogoMark";
import styles from "./PairingView.module.less";

const scanner = registerPlugin<{ scan: () => Promise<{ text?: string }> }>(
  "PhoneScanner",
);

type AuthMode = "account" | "pairing";

interface PairingViewProps {
  serverUrl: string;
  code: string;
  name: string;
  status: string;
  verificationCode?: string;
  existingDevice: boolean;
  canPair: boolean;
  paused: boolean;
  accountBusy: boolean;
  accountError: string;
  onChangeServerUrl: (next: string) => void;
  onChangeCode: (next: string, route?: string) => void;
  onChangeName: (next: string) => void;
  onSubmitAccountLogin: (username: string, password: string) => void;
  onSubmitClaim: () => void;
  onReconnect: () => void;
  onForget: () => void;
  onOpenDemo: () => void;
}

export function PairingView({
  serverUrl,
  code,
  name,
  status,
  verificationCode,
  existingDevice,
  canPair,
  paused,
  accountBusy,
  accountError,
  onChangeServerUrl,
  onChangeCode,
  onChangeName,
  onSubmitAccountLogin,
  onSubmitClaim,
  onReconnect,
  onForget,
  onOpenDemo,
}: PairingViewProps) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<AuthMode>("pairing");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pasteHint, setPasteHint] = useState("");
  const [showServerField, setShowServerField] = useState(
    () =>
      !DEFAULT_SERVER_URL ||
      (Boolean(serverUrl) && serverUrl !== DEFAULT_SERVER_URL),
  );
  const effectiveServerUrl = serverUrl.trim() || DEFAULT_SERVER_URL;

  function handleCodeChange(raw: string) {
    const parsed = parseInviteInput(raw);
    if (parsed.route) {
      setShowServerField(false);
      setPasteHint("已识别公网邀请，请核对电脑上的六位校验码。");
    } else if (parsed.serverUrl) {
      onChangeServerUrl(parsed.serverUrl);
      if (parsed.serverUrl !== DEFAULT_SERVER_URL) {
        setShowServerField(true);
      }
      setPasteHint("已自动识别配对链接中的服务器地址与配对码");
    } else {
      setPasteHint(
        parsed.code === undefined ? "请扫描电脑配对码或粘贴完整邀请链接。" : "",
      );
    }
    onChangeCode(parsed.code ?? "", parsed.route);
  }

  return (
    <main className={styles.page}>
      <div className={styles.hero}>
        <div className={styles.brandMark}>
          <OteamLogoMark size={44} />
        </div>
        <h1>Oteam 手机协同</h1>
        <p className={styles.subtitle}>
          扫码连接电脑，随时找助手、继续会话和查看任务。
        </p>
      </div>

      <section className={styles.card}>
        <div className={styles.modeTabs} role="tablist" aria-label="连接方式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "account"}
            data-active={mode === "account" || undefined}
            onClick={() => setMode("account")}
          >
            账号登录关联
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "pairing"}
            data-active={mode === "pairing" || undefined}
            onClick={() => setMode("pairing")}
          >
            扫码配对
          </button>
        </div>

        {mode === "account" ? (
          <form
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              onSubmitAccountLogin(username, password);
            }}
          >
            {accountError && (
              <div className={styles.errorBox} role="alert">
                {accountError}
              </div>
            )}

            {showServerField && (
              <label className={styles.field}>
                <span>
                  <Link2 size={14} />
                  Oteam 服务地址
                </span>
                <input
                  required
                  type="url"
                  inputMode="url"
                  placeholder="输入电脑或云端 Oteam 地址（如含端口）"
                  value={serverUrl}
                  onChange={(e) => onChangeServerUrl(e.target.value)}
                />
              </label>
            )}

            <label className={styles.field}>
              <span>
                <User size={14} />
                账号（用户名或邮箱）
              </span>
              <input
                required
                type="text"
                autoComplete="username"
                placeholder="与电脑端登录的同一个账号"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </label>

            <label className={styles.field}>
              <span>
                <KeyRound size={14} />
                密码
              </span>
              <input
                required
                type="password"
                autoComplete="current-password"
                placeholder="输入账号密码"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>

            <button
              type="submit"
              className={styles.primaryBtn}
              disabled={
                accountBusy ||
                !effectiveServerUrl ||
                !username.trim() ||
                !password
              }
            >
              <LogIn size={18} />
              {accountBusy ? "正在登录并关联电脑空间…" : "登录并关联电脑"}
            </button>

            {DEFAULT_SERVER_URL && (
              <button
                type="button"
                className={styles.serverToggle}
                onClick={() => {
                  if (showServerField) {
                    onChangeServerUrl(DEFAULT_SERVER_URL);
                    setShowServerField(false);
                  } else {
                    setShowServerField(true);
                  }
                }}
              >
                <Link2 size={13} />
                {showServerField
                  ? "使用官方服务地址"
                  : "切换私有化 / 自建服务器"}
              </button>
            )}
          </form>
        ) : (
          <>
            <div className={styles.statusRow} role="status">
              <span
                className={styles.statusDot}
                data-tone={
                  status === "connecting" || status === "pending"
                    ? "warn"
                    : status === "offline" ||
                      status === "revoked" ||
                      status === "invalid_pairing"
                    ? "danger"
                    : "brand"
                }
              />
              <span>{t("remote." + status, { defaultValue: status })}</span>
            </div>

            {existingDevice && verificationCode && (
              <div className={styles.verifyBox}>
                <span>桌面端核对验证码</span>
                <strong>{verificationCode}</strong>
              </div>
            )}

            {canPair && (
              <form
                className={styles.form}
                onSubmit={(event) => {
                  event.preventDefault();
                  onSubmitClaim();
                }}
              >
                {Capacitor.isPluginAvailable("PhoneScanner") && (
                  <button
                    type="button"
                    className={styles.primaryBtn}
                    onClick={async () => {
                      try {
                        const { text } = await scanner.scan();
                        if (text?.startsWith(relayOrigin + "/phone#"))
                          handleCodeChange(text);
                        else if (text) {
                          onChangeCode("");
                          setPasteHint("请扫描手机互联页面的配对码。");
                        }
                      } catch {
                        setPasteHint("无法打开相机，请粘贴完整邀请链接。");
                      }
                    }}
                  >
                    扫描电脑二维码
                  </button>
                )}
                {showServerField && (
                  <label className={styles.field}>
                    <span>
                      <Link2 size={14} />
                      Oteam 服务地址
                    </span>
                    <input
                      type="url"
                      inputMode="url"
                      placeholder="输入局域网或中继服务地址（如含端口）"
                      value={serverUrl}
                      onChange={(e) => onChangeServerUrl(e.target.value)}
                    />
                  </label>
                )}

                <label className={styles.field}>
                  <span>
                    <ShieldCheck size={14} />
                    12 位配对码（支持直接粘贴邀请链接）
                  </span>
                  <input
                    required
                    type="text"
                    autoComplete="one-time-code"
                    autoCapitalize="characters"
                    spellCheck={false}
                    placeholder="ABCD2345EFGH"
                    value={code}
                    onChange={(e) => handleCodeChange(e.target.value)}
                  />
                  {pasteHint && (
                    <small className={styles.hint}>{pasteHint}</small>
                  )}
                </label>

                <label className={styles.field}>
                  <span>
                    <Smartphone size={14} />
                    本机设备名称
                  </span>
                  <input
                    required
                    maxLength={64}
                    placeholder="例如 我的 Android 手机"
                    value={name}
                    onChange={(e) => onChangeName(e.target.value)}
                  />
                </label>

                <button
                  type="submit"
                  className={styles.primaryBtn}
                  disabled={code.length !== 12 || !name.trim()}
                >
                  <ShieldCheck size={18} />
                  发起安全配对
                </button>

                {DEFAULT_SERVER_URL && (
                  <button
                    type="button"
                    className={styles.serverToggle}
                    onClick={() => {
                      if (showServerField) {
                        onChangeServerUrl(DEFAULT_SERVER_URL);
                        setShowServerField(false);
                      } else {
                        setShowServerField(true);
                      }
                    }}
                  >
                    <Link2 size={13} />
                    {showServerField
                      ? "使用官方服务地址"
                      : "切换私有化 / 自建服务器"}
                  </button>
                )}
              </form>
            )}

            {paused && (
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={onReconnect}
              >
                重新连接桌面端
              </button>
            )}

            {existingDevice && (
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={onForget}
              >
                解除当前设备配对
              </button>
            )}
          </>
        )}
      </section>

      <div className={styles.previewBar}>
        <button
          type="button"
          className={styles.previewBtn}
          onClick={onOpenDemo}
        >
          <Eye size={16} />
          进入本地界面预览（无需先登录）
        </button>
      </div>
    </main>
  );
}
