import { useEffect, useMemo, useState } from "react";
import { connectPhone } from "@dashboard/api/modules/remote/phone";
import {
  createKeys,
  identityStore,
  type Claim,
  type Identity,
} from "@dashboard/api/modules/remote/identity";
import {
  sameScope,
  type RemoteApi,
  type Target,
} from "@dashboard/api/modules/remote/types";
import { clearPrivateData } from "@dashboard/api/modules/remote/journal";
import {
  createAccountRemoteApi,
  fetchAccountTargets,
  fetchSpaces,
  loginWithAccount,
  registerSelfDevice,
  type RemoteSpace,
} from "./api/accountClient";
import { createAccountV1Api } from "./api/mobileV1Api";
import { MobileShell } from "./components/MobileShell";
import { PairingView } from "./components/PairingView";
import { DEMO_TARGETS, createDemoApi, createDemoV1Api } from "./demoData";
import {
  bindAppForegroundResume,
  syncNativeStatusBar,
} from "./native/capacitorBridge";
import {
  readAccountSession,
  saveAccountSession,
  type AccountSession,
} from "./storage/accountSession";
import {
  buildRemoteWsUrl,
  parseInviteInput,
  relayOrigin,
  readServerUrl,
  saveServerUrl,
} from "./storage/serverConfig";

type Session = {
  identity: string;
  targets: Target[];
  api?: RemoteApi;
  path?: string;
};

export default function App() {
  const [accountSession, setAccountSession] = useState<AccountSession | null>(
    () => readAccountSession(),
  );
  const [serverUrl, setServerUrl] = useState(
    () => readAccountSession()?.serverUrl || readServerUrl(),
  );
  const [name, setName] = useState("Android 手机");
  const [code, setCode] = useState("");
  const [route, setRoute] = useState<string>();
  useEffect(() => {
    if (!window.location.hash) return;
    const invite = parseInviteInput(window.location.href);
    if (invite.code) {
      setCode(invite.code);
      setRoute(invite.route);
      if (invite.serverUrl) setServerUrl(invite.serverUrl);
    }
    history.replaceState(null, "", window.location.pathname);
  }, []);
  const [status, setStatus] = useState("connecting");
  const [credentials, setCredentials] = useState<Claim | Identity>();
  const [session, setSession] = useState<Session>();
  const [retry, setRetry] = useState(0);
  const [paused, setPaused] = useState(false);
  const [demoMode, setDemoMode] = useState(false);
  const [demoTargets, setDemoTargets] = useState<Target[]>(DEMO_TARGETS);
  const [dark, setDark] = useState(false);

  const [accountBusy, setAccountBusy] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [accountOnline, setAccountOnline] = useState(true);
  const [accountTargets, setAccountTargets] = useState<Target[]>([]);
  const [accountSpaces, setAccountSpaces] = useState<RemoteSpace[]>([]);
  const [accountSyncTick, setAccountSyncTick] = useState(0);

  const demoApi = useMemo(() => createDemoApi(), []);
  const demoV1Api = useMemo(() => createDemoV1Api(), []);
  const accountApi = useMemo(
    () =>
      accountSession
        ? createAccountRemoteApi(accountSession.serverUrl, accountSession.token)
        : undefined,
    [accountSession],
  );
  const accountV1Api = useMemo(
    () =>
      accountSession
        ? createAccountV1Api(accountSession.serverUrl, accountSession.token)
        : undefined,
    [accountSession],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    syncNativeStatusBar(dark);
  }, [dark]);

  // Restore pairing-code identity if not using an account session
  useEffect(() => {
    if (accountSession) return;
    let current = true;
    if (
      !window.isSecureContext ||
      !window.crypto?.subtle ||
      !window.indexedDB
    ) {
      setStatus("unsupported");
      return;
    }
    void identityStore
      .read()
      .then((device) => {
        if (!current) return;
        if (device) setCredentials(device);
        else setStatus("pair");
      })
      .catch(() => setStatus("storage"));
    return () => {
      current = false;
    };
  }, [accountSession]);

  // Sync spaces & targets when signed in via Oteam account
  useEffect(() => {
    if (!accountSession || demoMode) return;
    let active = true;
    let timer: number | undefined;

    const syncNow = async () => {
      try {
        const [spaces, targets] = await Promise.all([
          fetchSpaces(accountSession.serverUrl, accountSession.token).catch(
            () => [],
          ),
          fetchAccountTargets(accountSession.serverUrl, accountSession.token),
        ]);
        if (!active) return;
        setAccountSpaces(spaces);
        setAccountTargets(targets);
        setAccountOnline(true);
      } catch (err) {
        if (!active) return;
        const codeStatus = Number((err as { status?: number })?.status || 0);
        if (codeStatus === 401) {
          saveAccountSession(null);
          setAccountSession(null);
          setAccountError("登录已过期，请重新登录");
          return;
        }
        setAccountOnline(false);
      } finally {
        if (active) {
          timer = window.setTimeout(() => void syncNow(), 3000);
        }
      }
    };

    void syncNow();
    const trigger = () => {
      if (active && !document.hidden) {
        window.clearTimeout(timer);
        void syncNow();
      }
    };
    window.addEventListener("online", trigger);
    document.addEventListener("visibilitychange", trigger);
    const unbindResume = bindAppForegroundResume(trigger);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", trigger);
      document.removeEventListener("visibilitychange", trigger);
      unbindResume();
    };
  }, [accountSession, demoMode, accountSyncTick]);

  // Pairing-code WebSocket channel
  useEffect(() => {
    if (accountSession || !credentials || paused || demoMode) return;
    const claiming = "keys" in credentials;
    const device = claiming ? undefined : "phone:" + credentials.device_id;
    let active = true;
    let timer: number;
    const reconnect = () => {
      if (!active || document.hidden) return;
      setSession((value) => (value ? { ...value, api: undefined } : undefined));
      setRetry((r) => r + 1);
    };
    const later = () => {
      timer = window.setTimeout(reconnect, 2000);
    };
    let unbindResume: (() => void) | undefined;
    if (device) {
      window.addEventListener("online", reconnect);
      document.addEventListener("visibilitychange", reconnect);
      unbindResume = bindAppForegroundResume(reconnect);
    }
    const wsOverride = buildRemoteWsUrl(
      credentials.route ? relayOrigin : serverUrl,
    );
    const close = connectPhone(
      credentials,
      (state) => {
        if (!active) return;
        setStatus(state.type);
        if (state.type === "claimed") {
          setCode("");
          void identityStore
            .save(state.identity)
            .then(() => {
              if (active) setCredentials(state.identity);
            })
            .catch(() => {
              if (active) setStatus("storage");
            });
        } else if (state.type === "ready" && device) {
          setSession({
            identity: device,
            targets: state.targets,
            api: state.api,
            path: state.path,
          });
        } else if (state.type === "revoked") {
          if (device) clearPrivateData(device);
          setSession(undefined);
          setCredentials(undefined);
          void identityStore.clear().catch(() => setStatus("storage"));
        } else if (state.type === "pending") {
          setSession(undefined);
          later();
        } else if (
          state.type === "superseded" ||
          state.type === "forbidden" ||
          state.type === "snapshotError"
        ) {
          setSession(undefined);
          setPaused(true);
        } else if (device) {
          setSession((value) =>
            value ? { ...value, api: undefined } : undefined,
          );
          later();
        } else {
          setCredentials(undefined);
        }
      },
      wsOverride,
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", reconnect);
      unbindResume?.();
      close();
    };
  }, [accountSession, credentials, paused, retry, serverUrl, demoMode]);

  async function submitAccountLogin(username: string, password: string) {
    const cleanUrl = saveServerUrl(serverUrl);
    setServerUrl(cleanUrl);
    setAccountBusy(true);
    setAccountError("");
    try {
      const loginRes = await loginWithAccount(cleanUrl, username, password);
      const nextSession: AccountSession = {
        serverUrl: cleanUrl,
        token: loginRes.access_token,
        user: loginRes.user,
        activeSpaceId: "local",
      };
      // Best-effort silent device key registration under the same account
      if (window.isSecureContext && window.crypto?.subtle) {
        void createKeys()
          .then(async (keys) => {
            const spki = await window.crypto.subtle.exportKey(
              "spki",
              keys.publicKey,
            );
            const publicKey = btoa(
              String.fromCharCode(...new Uint8Array(spki)),
            );
            return registerSelfDevice(
              cleanUrl,
              loginRes.access_token,
              name,
              publicKey,
            );
          })
          .catch(() => undefined);
      }
      saveAccountSession(nextSession);
      setAccountSession(nextSession);
      setAccountOnline(true);
    } catch (err) {
      setAccountError(
        err instanceof Error
          ? err.message
          : "登录失败，请检查服务地址与账号密码",
      );
    } finally {
      setAccountBusy(false);
    }
  }

  async function submitClaim() {
    if (!route) saveServerUrl(serverUrl);
    setStatus("connecting");
    try {
      const keys = await createKeys();
      setCredentials({ name: name.trim(), code, keys, route });
    } catch {
      setStatus("storage");
    }
  }

  function forgetAll() {
    if (accountSession) {
      clearPrivateData(`account:${accountSession.user.id}`);
      saveAccountSession(null);
      setAccountSession(null);
      setAccountTargets([]);
      setAccountSpaces([]);
    }
    if (credentials && "device_id" in credentials) {
      clearPrivateData("phone:" + credentials.device_id);
    }
    setDemoMode(false);
    setSession(undefined);
    setCredentials(undefined);
    setStatus("pair");
    setRoute(undefined);
    setPaused(false);
    setCode("");
    void identityStore.clear().catch(() => setStatus("storage"));
  }

  if (demoMode) {
    return (
      <MobileShell
        identity="phone:demo-preview"
        deviceName={name}
        accountLabel="本地预览"
        serverHost={serverUrl || "本地示例数据"}
        connectionPath="direct"
        online
        demoMode
        dark={dark}
        targets={demoTargets}
        api={demoApi}
        v1Api={demoV1Api}
        onDenied={(target) =>
          setDemoTargets((prev) =>
            prev.filter((row) => !sameScope(row, target)),
          )
        }
        onToggleDark={() => setDark((v) => !v)}
        onReconnect={() => setDemoTargets([...DEMO_TARGETS])}
        onOpenPairing={() => setDemoMode(false)}
        onForgetDevice={() => setDemoMode(false)}
      />
    );
  }

  if (accountSession && accountApi) {
    const label =
      accountSession.user.display_name || accountSession.user.username;
    return (
      <MobileShell
        identity={`account:${accountSession.user.id}`}
        deviceName={name}
        accountLabel={label}
        serverHost={accountSession.serverUrl}
        connectionPath="direct"
        online={accountOnline}
        demoMode={false}
        dark={dark}
        spaces={accountSpaces}
        activeSpaceId={accountSession.activeSpaceId ?? "local"}
        targets={accountTargets}
        api={accountApi}
        v1Api={accountV1Api}
        onSelectSpace={(spaceId) => {
          const updated = { ...accountSession, activeSpaceId: spaceId };
          saveAccountSession(updated);
          setAccountSession(updated);
          setAccountSyncTick((n) => n + 1);
        }}
        onDenied={(target) =>
          setAccountTargets((prev) =>
            prev.filter((row) => !sameScope(row, target)),
          )
        }
        onToggleDark={() => setDark((v) => !v)}
        onReconnect={() => setAccountSyncTick((n) => n + 1)}
        onOpenPairing={forgetAll}
        onForgetDevice={forgetAll}
      />
    );
  }

  if (session) {
    return (
      <MobileShell
        identity={session.identity}
        deviceName={name}
        serverHost={
          credentials?.route ? relayOrigin : serverUrl || window.location.host
        }
        connectionPath={session.path}
        online={Boolean(session.api)}
        demoMode={false}
        dark={dark}
        targets={session.targets}
        api={session.api}
        onDenied={(target) =>
          setSession((value) =>
            value
              ? {
                  ...value,
                  targets: value.targets.filter(
                    (row) => !sameScope(row, target),
                  ),
                }
              : undefined,
          )
        }
        onToggleDark={() => setDark((v) => !v)}
        onReconnect={() => setRetry((r) => r + 1)}
        onOpenPairing={() => setSession(undefined)}
        onForgetDevice={forgetAll}
      />
    );
  }

  const existingDevice = Boolean(credentials && "device_id" in credentials);
  const canPair =
    !existingDevice &&
    ["pair", "revoked", "invalid_pairing", "offline"].includes(status);

  return (
    <PairingView
      serverUrl={serverUrl}
      code={code}
      name={name}
      status={status}
      verificationCode={
        credentials && "verification_code" in credentials
          ? credentials.verification_code
          : undefined
      }
      existingDevice={existingDevice}
      canPair={canPair}
      paused={paused}
      accountBusy={accountBusy}
      accountError={accountError}
      onChangeServerUrl={(next) => {
        setServerUrl(next);
        saveServerUrl(next);
      }}
      onChangeCode={(value, nextRoute) => {
        setCode(value);
        setRoute(nextRoute);
      }}
      onChangeName={setName}
      onSubmitAccountLogin={(u, p) => void submitAccountLogin(u, p)}
      onSubmitClaim={() => void submitClaim()}
      onReconnect={() => setPaused(false)}
      onForget={forgetAll}
      onOpenDemo={() => setDemoMode(true)}
    />
  );
}
