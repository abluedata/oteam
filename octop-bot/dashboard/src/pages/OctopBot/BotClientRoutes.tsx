import { lazy, Suspense, useEffect, type ReactElement } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router-dom";
import BrandLoading from "../../components/BrandLoading";
import ForbiddenPage from "../../components/ForbiddenPage";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  BOT_HOME,
  BOT_CLOUD,
  BOT_GUIDE,
  BOT_SETTINGS,
  botClientDestination,
} from "../../utils/botClientRoute";
import { getDesktopBridge } from "../../utils/desktopBridge";
import {
  canAccessPath,
  firstAccessibleBotSpacePath,
} from "../../utils/permissions";
import styles from "./index.module.less";

const Workspace = lazy(() => import("./index"));
const CloudWorkspace = lazy(() => import("./CloudWorkspace"));
const Settings = lazy(() => import("./BotClientSettings"));
const Setup = lazy(() => import("./BotClientSetup"));
const Guide = lazy(() => import("./BotGettingStarted"));

export function BotClientSetupRoute() {
  return (
    <Suspense fallback={<BrandLoading viewport />}>
      <Setup />
    </Suspense>
  );
}

function LegacyChat() {
  const location = useLocation();
  const user = useCurrentUser();
  const candidate = botClientDestination(location.pathname);
  const target =
    user && !canAccessPath(user, candidate)
      ? firstAccessibleBotSpacePath(user) ?? BOT_HOME
      : candidate;
  return <Navigate replace to={target} state={location.state} />;
}

function GuardedBotElement({ children }: { children: ReactElement }) {
  const user = useCurrentUser();
  const location = useLocation();
  if (user === null) {
    return <BrandLoading viewport />;
  }
  if (!canAccessPath(user, location.pathname)) {
    return <ForbiddenPage />;
  }
  return children;
}

function BotWildcardRedirect() {
  const user = useCurrentUser();
  if (user === null) {
    return <BrandLoading viewport />;
  }
  const fallback = firstAccessibleBotSpacePath(user);
  if (!fallback || !canAccessPath(user, fallback)) {
    return <ForbiddenPage />;
  }
  return <Navigate replace to={fallback} />;
}

export default function BotClientRoutes() {
  const navigate = useNavigate();
  const location = useLocation();
  const user = useCurrentUser();
  useEffect(
    () =>
      getDesktopBridge()?.onBotShortcut?.((action) => {
        if (action === "cloud") {
          if (location.pathname !== BOT_CLOUD)
            navigate(BOT_CLOUD, { state: { from: location.pathname } });
          return;
        }
        const inDirectory = /^\/octop-bot\/(bots|groups|my-ai|experiences)(?:\/|$)/i.test(
          location.pathname,
        );
        const home = firstAccessibleBotSpacePath(user) ?? BOT_HOME;
        navigate(inDirectory ? location.pathname : home, {
          state: { botShortcut: action },
          replace: inDirectory,
        });
      }),
    [location.pathname, navigate, user],
  );
  useEffect(
    () =>
      getDesktopBridge()?.onOpenBotSettings?.(() => {
        if (location.pathname !== BOT_SETTINGS)
          navigate(BOT_SETTINGS, { state: { from: location.pathname } });
      }),
    [location.pathname, navigate],
  );
  return (
    <div className={styles.client} data-bot-client>
      <Suspense fallback={<BrandLoading viewport />}>
        <Routes>
          <Route
            path={BOT_HOME}
            element={
              <GuardedBotElement>
                <Workspace />
              </GuardedBotElement>
            }
          />
          <Route
            path="/octop-bot/my-ai"
            element={<Navigate replace to="/octop-bot/bots" />}
          />
          <Route
            path="/octop-bot/bots"
            element={
              <GuardedBotElement>
                <Workspace />
              </GuardedBotElement>
            }
          />
          <Route
            path="/octop-bot/experiences"
            element={
              <GuardedBotElement>
                <Workspace />
              </GuardedBotElement>
            }
          />
          <Route
            path={BOT_CLOUD}
            element={
              <GuardedBotElement>
                <CloudWorkspace />
              </GuardedBotElement>
            }
          />
          <Route
            path={BOT_GUIDE}
            element={
              <GuardedBotElement>
                <Guide />
              </GuardedBotElement>
            }
          />
          <Route
            path="/octop-bot/bots/:agentId/:threadId?"
            element={
              <GuardedBotElement>
                <Workspace />
              </GuardedBotElement>
            }
          />
          <Route
            path="/octop-bot/groups/:groupId"
            element={
              <GuardedBotElement>
                <Workspace />
              </GuardedBotElement>
            }
          />
          <Route path={BOT_SETTINGS} element={<Settings />} />
          <Route
            path="/admin/models"
            element={<Navigate replace to={BOT_SETTINGS} />}
          />
          <Route path="/chat/:agentId?/:threadId?" element={<LegacyChat />} />
          <Route path="*" element={<BotWildcardRedirect />} />
        </Routes>
      </Suspense>
    </div>
  );
}
