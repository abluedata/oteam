import { lazy } from "react";
import { Navigate, useLocation, useParams } from "react-router-dom";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useServerCapabilities } from "../hooks/useServerCapabilities";
import { resolveLandingPath } from "../utils/permissions";

// Lazy-loaded pages — Common
const RemotePage = lazy(() => import("../pages/Remote"));
const ReplayPage = lazy(() => import("../pages/Remote/ReplayPage"));
const SessionsPage = lazy(() => import("../pages/Sessions"));
const WorkspacesPage = lazy(() => import("../pages/Workspaces"));
const WorkspaceAppsPage = lazy(() => import("../pages/WorkspaceApps"));
const OctopBotPage = lazy(() => import("../pages/OctopBot"));
const BotGettingStartedPage = lazy(
  () => import("../pages/OctopBot/BotGettingStarted"),
);
const ExpertsPage = lazy(() => import("../pages/Experts"));
const CronJobsPage = lazy(() => import("../pages/Control/CronJobs"));
const ConnectorsPage = lazy(() => import("../pages/Agent/Connectors"));
const SkillPackagesPage = lazy(() => import("../pages/SkillPackages"));
const KnowledgeBasesPage = lazy(() => import("../pages/KnowledgeBases"));
const BridgePage = lazy(() => import("../pages/Settings/Bridge"));
const PersonalizationPage = lazy(
  () => import("../pages/Agent/Personalization"),
);
const ACPPage = lazy(() => import("../pages/Agent/ACP"));
const TokenUsagePage = lazy(() => import("../pages/Control/TokenUsage"));

// Lazy-loaded pages — Control
const RemoteDesktopPage = lazy(() => import("../pages/Control/RemoteDesktop"));

// Lazy-loaded pages — Settings
const PhoneSettingsPage = lazy(() => import("../pages/Settings/PhoneSettings"));
const ModelsPage = lazy(() => import("../pages/Settings/Models"));

// Lazy-loaded pages — Admin
const OctopAdminUsersPage = lazy(() => import("../pages/Admin/Users"));
const AdminSecurityPage = lazy(() => import("../pages/Settings/Security"));
const AdvancedSettingsPage = lazy(
  () => import("../pages/Settings/AdvancedSettings"),
);
const AdminStoragePage = lazy(() => import("../pages/Admin/Storage"));
const AdminPluginsPage = lazy(() => import("../pages/Admin/Plugins"));
const AgentConfigPage = lazy(() => import("../pages/Agent/Config"));

// Misc
const PwaDebugPage = lazy(() => import("../pages/PwaDebug"));
const NotFoundPage = lazy(() => import("../components/NotFoundPage"));

function RedirectPreserveSearch({ to }: { to: string }) {
  const location = useLocation();
  return (
    <Navigate
      to={`${to}${location.search}${location.hash}`}
      state={location.state}
      replace
    />
  );
}

function RedirectLegacyBotToChat() {
  const location = useLocation();
  const { agentId, threadId } = useParams();
  const base = agentId
    ? `/chat/${encodeURIComponent(agentId)}${
        threadId ? `/${encodeURIComponent(threadId)}` : ""
      }`
    : "/chat";
  return (
    <Navigate
      to={`${base}${location.search}${location.hash}`}
      state={location.state}
      replace
    />
  );
}

function DefaultHomeRedirect() {
  const user = useCurrentUser();
  const caps = useServerCapabilities();
  return (
    <Navigate
      to={resolveLandingPath(user, "/chat", {
        mobileEnabled: caps.mobileEnabled,
      })}
      replace
    />
  );
}

export interface RouteConfig {
  path: string;
  element: React.ReactNode;
  /** When true, the route uses a wrapper component instead of a plain element */
  useWrapper?: boolean;
}

export const pathToKey: Record<string, string> = {
  "/remote": "remote",
  "/remote/replay": "remote",
  "/chat": "chat",
  "/sessions": "sessions",
  "/workspaces": "workspaces",
  "/apps": "apps",
  "/team-tasks": "octop-bot",
  "/octop-bot": "octop-bot",
  "/octop-bot/experiences": "octop-bot-exp",
  // Common
  "/experts": "experts",
  "/tasks": "tasks",
  "/connectors": "connectors",
  "/skill-packages": "skill-packages",
  "/knowledge-bases": "knowledge-bases",
  "/bridge": "bridge",
  "/settings/phone": "phone-settings",
  "/personalization": "personalization",
  "/personalization/skills": "personalization",
  "/personalization/tools": "personalization",
  "/personalization/plugins": "personalization",
  "/personalization/subagents": "personalization",
  "/personalization/channels": "channels",
  "/personalization/mbti": "personalization",
  "/personalization/memory": "personalization",
  "/skills": "personalization",
  "/token-usage": "token-usage",
  "/agent-config": "agent-config",
  // Control
  "/acp": "acp",
  "/channels": "channels",
  "/workbench": "workbench",
  "/workbench/terminal": "workbench",
  "/workbench/browser": "workbench",
  "/workbench/cloud": "workbench",
  "/terminal": "workbench",
  "/remote-browser": "workbench",
  "/remote-desktop": "remote-desktop",
  "/remote-desktop/desktop": "remote-desktop",
  "/remote-desktop/phone": "remote-desktop",
  "/remote-desktop/phone/screen": "remote-desktop",
  "/remote-desktop/phone/shell": "remote-desktop",
  "/remote-phone": "remote-desktop",
  "/remote-android": "remote-desktop",
  "/subagents": "personalization",
  "/mbti": "personalization",
  "/memory": "personalization",
  // Admin
  "/admin/models": "models",
  // Admin
  "/admin/users": "admin-users",
  "/admin/backend": "admin-storage",
  "/admin/plugins": "admin-plugins",
  "/admin/advanced": "admin-advanced",
  "/admin/security": "admin-security",
};

/**
 * Pages that should fill the entire content area without padding/scroll wrapper.
 */
export const FULLSCREEN_PATHS = new Set([
  "/remote",
  "/remote/replay",
  "/workbench",
  "/workbench/terminal",
  "/workbench/browser",
  "/workbench/cloud",
  "/chat",
  "/sessions",
  "/workspaces",
  "/apps",
  "/team-tasks",
  "/octop-bot",
  "/octop-bot/experiences",
  "/octop-bot/guide",
  "/remote-desktop",
  "/remote-desktop/desktop",
  "/remote-desktop/phone",
  "/remote-desktop/phone/screen",
  "/remote-desktop/phone/shell",
  "/remote-phone",
]);

/**
 * Pages that provide their own compact mobile header.
 */
export const SELF_HEADER_PATHS = new Set<string>([]);

/** Mobile-only fullscreen pages (custom header + no content padding). */
export const MOBILE_FULLSCREEN_PATHS = new Set<string>([]);

import { normalizeRoutePath } from "../utils/permissions";

export function isWorkbenchPath(pathname: string): boolean {
  const norm = normalizeRoutePath(pathname);
  return norm === "/workbench" || norm.startsWith("/workbench/");
}

export function isRemoteDesktopPath(pathname: string): boolean {
  const norm = normalizeRoutePath(pathname);
  return norm === "/remote-desktop" || norm.startsWith("/remote-desktop/");
}

export function isPersonalizationPath(pathname: string): boolean {
  const norm = normalizeRoutePath(pathname);
  return norm === "/personalization" || norm.startsWith("/personalization/");
}

export function resolveSelectedKey(pathname: string): string {
  const norm = normalizeRoutePath(pathname);
  if (pathToKey[norm]) return pathToKey[norm];
  if (norm === "/octop-bot/my-ai" || norm.startsWith("/octop-bot/bots")) {
    return "chat";
  }
  if (norm.startsWith("/octop-bot/")) return "octop-bot";
  if (norm.startsWith("/workspaces/")) return "workspaces";
  if (norm.startsWith("/apps/")) return "apps";
  if (norm.startsWith("/sessions/")) return "sessions";
  if (norm.startsWith("/team-tasks/")) return "octop-bot";
  if (norm.startsWith("/chat/")) return "chat";
  if (norm.startsWith("/workbench/")) return "workbench";
  if (norm.startsWith("/remote-desktop/")) return "remote-desktop";
  if (norm.startsWith("/personalization/")) return "personalization";
  return "";
}

export const routeConfigs: RouteConfig[] = [
  // Chat (handled via ChatWithKey wrapper in MainLayout)
  { path: "/chat", element: null, useWrapper: true },
  { path: "/chat/groups/:groupId", element: null, useWrapper: true },
  { path: "/chat/:agentId", element: null, useWrapper: true },
  { path: "/chat/:agentId/:threadId", element: null, useWrapper: true },

  { path: "/remote", element: <RemotePage /> },
  { path: "/remote/replay", element: <ReplayPage /> },
  { path: "/sessions", element: <SessionsPage /> },
  { path: "/sessions/s/:sessionKey", element: <SessionsPage /> },
  { path: "/sessions/:agentId", element: <SessionsPage /> },
  { path: "/sessions/:agentId/:threadId", element: <SessionsPage /> },
  { path: "/workspaces", element: <WorkspacesPage /> },
  { path: "/workspaces/:workspaceId", element: <WorkspacesPage /> },
  { path: "/apps", element: <WorkspaceAppsPage /> },
  { path: "/apps/:appId", element: <WorkspaceAppsPage /> },
  { path: "/team-tasks", element: <RedirectPreserveSearch to="/octop-bot" /> },
  { path: "/team-tasks/:groupId", element: <OctopBotPage /> },
  { path: "/octop-bot", element: <OctopBotPage /> },
  {
    path: "/octop-bot/my-ai",
    element: <RedirectPreserveSearch to="/chat" />,
  },
  {
    path: "/octop-bot/team-dialogue",
    element: <RedirectPreserveSearch to="/octop-bot/experiences" />,
  },
  { path: "/octop-bot/experiences", element: <OctopBotPage /> },
  { path: "/octop-bot/guide", element: <BotGettingStartedPage /> },
  {
    path: "/octop-bot/settings",
    element: <RedirectPreserveSearch to="/admin/models" />,
  },
  {
    path: "/octop-bot/bots",
    element: <RedirectPreserveSearch to="/chat" />,
  },
  {
    path: "/octop-bot/bots/:agentId/:threadId?",
    element: <RedirectLegacyBotToChat />,
  },
  { path: "/octop-bot/groups/:groupId", element: <OctopBotPage /> },

  // Common
  { path: "/experts", element: <ExpertsPage /> },
  { path: "/tasks", element: <CronJobsPage /> },
  { path: "/connectors", element: <ConnectorsPage /> },
  { path: "/skill-packages", element: <SkillPackagesPage /> },
  { path: "/knowledge-bases", element: <KnowledgeBasesPage /> },
  { path: "/bridge", element: <BridgePage /> },
  { path: "/settings/phone", element: <PhoneSettingsPage /> },
  {
    path: "/personalization/acp",
    element: <RedirectPreserveSearch to="/acp" />,
  },
  { path: "/personalization/*", element: <PersonalizationPage /> },
  {
    path: "/skills",
    element: <RedirectPreserveSearch to="/personalization/skills" />,
  },
  { path: "/token-usage", element: <TokenUsagePage /> },

  // Control (RequirePermission via pathPermissionKeys in MainLayout)
  { path: "/acp", element: <ACPPage /> },
  {
    path: "/channels",
    element: <RedirectPreserveSearch to="/personalization/channels" />,
  },
  // Workbench (terminal + browser) is keep-alive mounted in MainLayout.
  { path: "/workbench", element: null },
  { path: "/workbench/terminal", element: null },
  { path: "/workbench/browser", element: null },
  { path: "/workbench/cloud", element: null },
  {
    path: "/terminal",
    element: <RedirectPreserveSearch to="/workbench/terminal" />,
  },
  {
    path: "/remote-browser",
    element: <RedirectPreserveSearch to="/workbench/browser" />,
  },
  { path: "/remote-desktop", element: <RemoteDesktopPage /> },
  { path: "/remote-desktop/desktop", element: <RemoteDesktopPage /> },
  { path: "/remote-desktop/phone", element: <RemoteDesktopPage /> },
  { path: "/remote-desktop/phone/screen", element: <RemoteDesktopPage /> },
  { path: "/remote-desktop/phone/shell", element: <RemoteDesktopPage /> },
  {
    path: "/remote-phone",
    element: <RedirectPreserveSearch to="/remote-desktop/phone" />,
  },
  {
    path: "/remote-android",
    element: <Navigate to="/remote-desktop/phone" replace />,
  },
  {
    path: "/subagents",
    element: <RedirectPreserveSearch to="/personalization/subagents" />,
  },
  {
    path: "/mbti",
    element: <RedirectPreserveSearch to="/personalization/mbti" />,
  },
  {
    path: "/memory",
    element: <RedirectPreserveSearch to="/personalization/memory" />,
  },
  { path: "/workspace", element: <Navigate to="/experts" replace /> },

  // Settings
  { path: "/admin/models", element: <ModelsPage /> },

  // Admin (RequirePermission wrapper applied in MainLayout)
  { path: "/admin/users", element: <OctopAdminUsersPage /> },
  {
    path: "/admin/sso",
    element: <Navigate to="/admin/users?tab=oidc" replace />,
  },
  {
    path: "/admin/shared-models",
    element: <Navigate to="/admin/models" replace />,
  },
  { path: "/models", element: <Navigate to="/admin/models" replace /> },
  { path: "/admin/backend", element: <AdminStoragePage /> },
  {
    path: "/admin/audit",
    element: <Navigate to="/admin/security?tab=audit" replace />,
  },
  { path: "/admin/agents", element: <Navigate to="/admin/users" replace /> },
  { path: "/admin/plugins", element: <AdminPluginsPage /> },
  { path: "/admin/advanced", element: <AdvancedSettingsPage /> },
  { path: "/admin/security", element: <AdminSecurityPage /> },
  {
    path: "/admin/voice",
    element: <Navigate to="/admin/models?tab=voice" replace />,
  },
  {
    path: "/admin/updates",
    element: <Navigate to="/admin/advanced?tab=updates" replace />,
  },

  // Legacy redirects — keeps old bookmarks working
  { path: "/admin/storage", element: <Navigate to="/admin/backend" replace /> },
  { path: "/orca/cron", element: <Navigate to="/tasks" replace /> },
  { path: "/orca/channels", element: <Navigate to="/channels" replace /> },
  {
    path: "/orca/admin/users",
    element: <Navigate to="/admin/users" replace />,
  },
  {
    path: "/orca/admin/audit",
    element: <Navigate to="/admin/security?tab=audit" replace />,
  },
  { path: "/octop/cron", element: <Navigate to="/tasks" replace /> },
  { path: "/octop/channels", element: <Navigate to="/channels" replace /> },
  {
    path: "/octop/admin/users",
    element: <Navigate to="/admin/users" replace />,
  },
  {
    path: "/octop/admin/audit",
    element: <Navigate to="/admin/security?tab=audit" replace />,
  },
  {
    path: "/advanced-settings",
    element: <Navigate to="/admin/advanced" replace />,
  },
  { path: "/environments", element: <Navigate to="/admin/advanced" replace /> },
  { path: "/agent-config", element: <AgentConfigPage /> },
  {
    path: "/updates",
    element: <Navigate to="/admin/advanced?tab=updates" replace />,
  },
  {
    path: "/plugins",
    element: <Navigate to="/admin/plugins" replace />,
  },
  { path: "/cron-jobs", element: <Navigate to="/tasks" replace /> },

  // Misc
  { path: "/pwa-debug", element: <PwaDebugPage /> },
  { path: "/", element: <DefaultHomeRedirect /> },
  { path: "*", element: <NotFoundPage /> },
];
