import { createDemoWorkspaceApps } from "./demoWorkspaceApps";
import type {
  Command,
  Receipt,
  RemoteApi,
  Snapshot,
  Target,
} from "@dashboard/api/modules/remote/types";
import type {
  LocalSessionDetail,
  LocalSessionsOverview,
  MobileV1Api,
  RepoGrantsOverview,
  StandaloneWorkspaceGitDiff,
  StandaloneWorkspaceGitStatus,
  StandaloneWorkspaceItem,
} from "./api/mobileV1Api";

export const DEMO_TARGETS: Target[] = [
  {
    target_type: "team_task",
    target_id: "task-multi-repo-v1",
    title: "跨仓联动：仅允许改前端，后端保持只读",
    run_id: "run-demo-1",
    status: "waiting",
    capabilities: ["read", "approve", "reject", "append", "stop", "resume"],
    pending_count: 1,
  },
  {
    target_type: "group",
    target_id: "group-product-rd",
    title: "产品研发协同组",
    run_id: "run-demo-2",
    status: "running",
    capabilities: ["read"],
    pending_count: 0,
  },
  {
    target_type: "thread",
    target_id: "thread-xiao-o",
    title: "个人助手小 O",
    run_id: "run-demo-3",
    status: "running",
    capabilities: ["read"],
    pending_count: 0,
  },
  {
    target_type: "team_task",
    target_id: "task-sessions-perf",
    title: "优化本地多智能体会话加载与缓存",
    run_id: "run-demo-4",
    status: "running",
    capabilities: ["read", "append", "stop"],
    pending_count: 0,
  },
];

export function createDemoApi(): RemoteApi {
  const snapshots = new Map<string, Snapshot>();
  const now = Math.floor(Date.now() / 1000);

  for (const target of DEMO_TARGETS) {
    snapshots.set(`${target.target_type}:${target.target_id}`, {
      target_type: target.target_type,
      target_id: target.target_id,
      run_id: target.run_id ?? "run-demo",
      generation: 1,
      requirements_version: 1,
      status: target.status,
      stream_id: `stream-${target.target_id}`,
      epoch: 1,
      through_seq: 2,
      capabilities: target.capabilities,
      pending:
        target.pending_count && target.pending_count > 0
          ? [
              {
                pending_id: "pend-demo-1",
                kind: "decision",
                seat_id: "seat-approver",
                assignee_id: 1,
                revision: 1,
                summary:
                  "前端仓（frontend-web）已写入 Banner 与 Theme 两处改动；请确认是否继续下一阶段验收。",
                expires_at: now + 3600,
                requirements_version: 1,
              },
            ]
          : [],
      steps: [
        {
          step_id: "step-1",
          node_id: "多仓权限检查",
          status: "completed",
          generation: 1,
          requirements_version: 1,
        },
        {
          step_id: "step-2",
          node_id: "人工决策与多仓核对",
          status: target.status === "waiting" ? "waiting" : "running",
          generation: 1,
          requirements_version: 1,
        },
      ],
      appends: [],
      messages: [
        {
          message_id: "m-1",
          speaker_id: "Oteam 协调器",
          text: `已同步「${target.title}」的最新桌面端上下文，可在手机端直接审批、叫停、查仓或按单仓撤回写权限。`,
        },
      ],
    });
  }

  return {
    async snapshot(target) {
      const key = `${target.target_type}:${target.target_id}`;
      const existing = snapshots.get(key);
      if (!existing) throw { status: 404 };
      return structuredClone(existing);
    },
    subscribe() {
      return () => undefined;
    },
    async command(cmd: Command): Promise<Receipt> {
      const key = `${cmd.target_type}:${cmd.target_id}`;
      const current = snapshots.get(key);
      if (current && cmd.text) {
        current.messages.push({
          message_id: `m-${Date.now()}`,
          speaker_id: "我（手机端）",
          text: cmd.text,
        });
      }
      if (current && (cmd.kind === "approve" || cmd.kind === "reject")) {
        current.pending = [];
        current.status = cmd.kind === "approve" ? "running" : "paused";
      }
      return {
        target_type: cmd.target_type,
        target_id: cmd.target_id,
        run_id: cmd.run_id ?? "run-demo",
        generation: cmd.generation ?? 1,
        requirements_version: cmd.requirements_version ?? 1,
        status: current?.status ?? "running",
        command_id: cmd.command_id,
        kind: cmd.kind,
        received_at: Math.floor(Date.now() / 1000),
      };
    },
    async lookup() {
      return null;
    },
  };
}

export function createDemoV1Api(): MobileV1Api {
  const now = Math.floor(Date.now() / 1000);

  const demoWorkspaces: StandaloneWorkspaceItem[] = [
    {
      id: "ws-fe",
      name: "frontend-web",
      display_path: "D:/workspace/frontend-web",
      root_path: "D:/workspace/frontend-web",
      kind: "local_dir",
      is_git_repo: true,
      branch: "1.0",
      changed_count: 2,
      exists: true,
      can_remove: false,
    },
    {
      id: "ws-be",
      name: "backend-api",
      display_path: "D:/workspace/backend-api",
      root_path: "D:/workspace/backend-api",
      kind: "local_dir",
      is_git_repo: true,
      branch: "main",
      changed_count: 0,
      exists: true,
      can_remove: false,
    },
  ];

  const sessionsOverview: LocalSessionsOverview = {
    total_sessions: 3,
    running_sessions: 1,
    engines: [
      {
        provider: "codex",
        label: "Codex",
        available: true,
        can_create: true,
        can_resume: true,
        default_model: "gpt-6.2-astra",
        models: ["gpt-6.2-astra", "gpt-6.2-sol"],
        efforts: ["low", "medium", "high"],
      },
      {
        provider: "antigravity",
        label: "Antigravity",
        available: true,
        can_create: true,
        can_resume: true,
        default_model: "gemini-4-carbon",
        models: ["gemini-4-carbon"],
        efforts: ["low", "medium", "high"],
      },
      {
        provider: "oteam",
        label: "Oteam",
        available: true,
        can_create: true,
        can_resume: true,
        default_model: "",
        models: [],
        efforts: [],
      },
    ],
    recent: [],
    workspaces: [
      {
        workspace_id: "ws-fe",
        workspace_name: "frontend-web",
        workspace_path: "D:/workspace/frontend-web",
        branch: "1.0",
        is_registered: true,
        is_worktree: false,
        parent_workspace_id: null,
        running_count: 1,
        session_count: 2,
        sessions: [
          {
            session_key: "codex:demo-fe-1",
            provider: "codex",
            provider_label: "Codex",
            native_id: "demo-fe-1",
            agent_id: null,
            thread_id: null,
            workspace_id: "ws-fe",
            workspace_name: "frontend-web",
            workspace_path: "D:/workspace/frontend-web",
            cwd: "D:/workspace/frontend-web",
            branch: "1.0",
            title: "对齐安卓端 1.0 四层架构与会话页",
            preview: "已完成四层底部导航与按仓撤权卡片联调。",
            model: "gpt-6.2-astra",
            effort: "high",
            status: "running",
            is_turn_active: true,
            live_draft_preview: "",
            updated_at: now - 120,
            can_resume: true,
            can_cancel: true,
          },
          {
            session_key: "antigravity:demo-fe-2",
            provider: "antigravity",
            provider_label: "Antigravity",
            native_id: "demo-fe-2",
            agent_id: null,
            thread_id: null,
            workspace_id: "ws-fe",
            workspace_name: "frontend-web",
            workspace_path: "D:/workspace/frontend-web",
            cwd: "D:/workspace/frontend-web",
            branch: "1.0",
            title: "复核随行工作区抽屉差异视图",
            preview: "浅色与深色模式逐行差异高亮核对通过。",
            model: "gemini-4-carbon",
            effort: "medium",
            status: "idle",
            is_turn_active: false,
            live_draft_preview: "",
            updated_at: now - 1800,
            can_resume: true,
            can_cancel: false,
          },
        ],
      },
      {
        workspace_id: "ws-be",
        workspace_name: "backend-api",
        workspace_path: "D:/workspace/backend-api",
        branch: "main",
        is_registered: true,
        is_worktree: false,
        parent_workspace_id: null,
        running_count: 0,
        session_count: 1,
        sessions: [
          {
            session_key: "oteam:demo-be-1",
            provider: "oteam",
            provider_label: "Oteam",
            native_id: "demo-be-1",
            agent_id: "exec-1",
            thread_id: "t-be-1",
            workspace_id: "ws-be",
            workspace_name: "backend-api",
            workspace_path: "D:/workspace/backend-api",
            cwd: "D:/workspace/backend-api",
            branch: "main",
            title: "梳理后端只读仓拦截边界",
            preview: "已确认只读仓写入拦截 0 字节并进入申请队列。",
            model: "",
            effort: "",
            status: "idle",
            is_turn_active: false,
            live_draft_preview: "",
            updated_at: now - 3600,
            can_resume: true,
            can_cancel: false,
          },
        ],
      },
    ],
  };
  sessionsOverview.recent = sessionsOverview.workspaces.flatMap(
    (w) => w.sessions,
  );

  const details = new Map<string, LocalSessionDetail>();
  for (const s of sessionsOverview.recent) {
    details.set(s.session_key, {
      session: s,
      has_more: false,
      messages: [
        {
          message_id: `${s.session_key}-u1`,
          role: "user",
          content: s.title,
          thinking: "",
          tool_summary: "",
          model: "",
          created_at: (s.updated_at ?? now) - 90,
        },
        {
          message_id: `${s.session_key}-a1`,
          role: "assistant",
          content: s.preview,
          thinking: "先核对工作区代码与 1.0 契约，再执行修改并验证结果。",
          tool_summary: "Read, Edit",
          model: s.model,
          effort: s.effort,
          created_at: s.updated_at ?? now,
        },
      ],
    });
  }

  let repoGrants: RepoGrantsOverview = {
    group_id: "task-multi-repo-v1",
    goal_revoked: false,
    repos: [
      {
        source_id: "ws-fe",
        name: "frontend-web",
        source_type: "local_dir",
        allowed_action: "write",
        revoked: false,
        revoked_at: null,
        write_count: 2,
        writes: [
          {
            write_id: "w-1",
            group_id: "task-multi-repo-v1",
            run_id: "run-demo-1",
            step_id: "step-1",
            source_id: "ws-fe",
            agent_id: "ai-executor",
            actor_user_id: 1,
            rel_path: "src/Banner.tsx",
            operation: "create",
            before_sha256: "",
            after_sha256: "651cb0d188a0f3e2",
            bytes_written: 128,
            created_at: now - 600,
          },
          {
            write_id: "w-2",
            group_id: "task-multi-repo-v1",
            run_id: "run-demo-1",
            step_id: "step-1",
            source_id: "ws-fe",
            agent_id: "ai-executor",
            actor_user_id: 1,
            rel_path: "src/Theme.ts",
            operation: "update",
            before_sha256: "00112233",
            after_sha256: "21cefb7599c1a044",
            bytes_written: 256,
            created_at: now - 300,
          },
        ],
      },
      {
        source_id: "ws-be",
        name: "backend-api",
        source_type: "local_dir",
        allowed_action: "read",
        revoked: false,
        revoked_at: null,
        write_count: 0,
        writes: [],
      },
    ],
    pending_requests: [
      {
        request_id: "req-demo-be-1",
        group_id: "task-multi-repo-v1",
        run_id: "run-demo-1",
        source_id: "ws-be",
        source_name: "backend-api",
        agent_id: "ai-executor",
        rel_path: "api/billing.py",
        reason: "需要补齐后端计费接口定义",
        status: "pending",
        decided_by: null,
        decided_at: null,
        created_at: now - 180,
      },
    ],
  };

  return {
    apps: createDemoWorkspaceApps(),
    async listLocalSessions(status = "all") {
      if (status !== "running") return structuredClone(sessionsOverview);
      const copy = structuredClone(sessionsOverview);
      copy.recent = copy.recent.filter((s) => s.status === "running");
      copy.workspaces = copy.workspaces
        .map((g) => ({
          ...g,
          sessions: g.sessions.filter((s) => s.status === "running"),
        }))
        .filter((g) => g.sessions.length > 0);
      return copy;
    },
    async getLocalSessionDetail(sessionKey) {
      const hit = details.get(sessionKey);
      if (!hit) throw new Error("未找到该示例会话");
      return structuredClone(hit);
    },
    async sendLocalSession(body) {
      const hit = details.get(body.session_key);
      if (!hit) throw new Error("未找到该示例会话");
      hit.messages.push(
        {
          message_id: `u-${Date.now()}`,
          role: "user",
          content: body.prompt,
          thinking: "",
          tool_summary: "",
          model: "",
          created_at: Math.floor(Date.now() / 1000),
        },
        {
          message_id: `a-${Date.now() + 1}`,
          role: "assistant",
          content: `（本地示例回复）已收到「${body.prompt}」，登录真实账号后将直接派给电脑端 ${hit.session.provider_label} 执行。`,
          thinking: "",
          tool_summary: "",
          model: hit.session.model,
          effort: hit.session.effort,
          created_at: Math.floor(Date.now() / 1000),
        },
      );
      return {
        session_key: hit.session.session_key,
        turn_id: `turn-${Date.now()}`,
        session: structuredClone(hit.session),
      };
    },
    async createLocalSession(body) {
      const key = `${body.provider}:demo-${Date.now()}`;
      const ws =
        sessionsOverview.workspaces.find(
          (w) => w.workspace_id === body.workspace_id,
        ) ?? sessionsOverview.workspaces[0];
      const summary = {
        session_key: key,
        provider: body.provider,
        provider_label: body.provider.toUpperCase(),
        native_id: key,
        agent_id: null,
        thread_id: null,
        workspace_id: ws.workspace_id,
        workspace_name: ws.workspace_name,
        workspace_path: ws.workspace_path,
        cwd: ws.workspace_path,
        branch: ws.branch,
        title: body.prompt.slice(0, 36) || "新建示例会话",
        preview: body.prompt || "已创建本地示例会话",
        model: body.model ?? "",
        effort: body.effort ?? "",
        status: "idle" as const,
        is_turn_active: false,
        live_draft_preview: "",
        updated_at: Math.floor(Date.now() / 1000),
        can_resume: true,
        can_cancel: false,
      };
      ws.sessions.unshift(summary);
      sessionsOverview.recent.unshift(summary);
      sessionsOverview.total_sessions += 1;
      details.set(key, { session: summary, messages: [], has_more: false });
      return { session_key: key, turn_id: "turn-new", session: summary };
    },
    async cancelLocalSession(sessionKey) {
      const hit = details.get(sessionKey);
      if (!hit) throw new Error("未找到会话");
      hit.session.is_turn_active = false;
      hit.session.status = "idle";
      return structuredClone(hit.session);
    },
    async listWorkspaces() {
      return {
        items: structuredClone(demoWorkspaces),
        capabilities: {
          is_admin: true,
          in_container: false,
          git_available: true,
          workspace_root_dir: null,
        },
      };
    },
    async listWorkspaceFiles(_wsId, path = ".") {
      return {
        path,
        query: "",
        truncated: false,
        entries:
          path === "src"
            ? [
                {
                  name: "Banner.tsx",
                  path: "src/Banner.tsx",
                  is_dir: false,
                  size: 128,
                  modified_ms: Date.now(),
                },
                {
                  name: "Theme.ts",
                  path: "src/Theme.ts",
                  is_dir: false,
                  size: 256,
                  modified_ms: Date.now(),
                },
              ]
            : [
                {
                  name: "src",
                  path: "src",
                  is_dir: true,
                  size: 0,
                  modified_ms: Date.now(),
                },
                {
                  name: "README.md",
                  path: "README.md",
                  is_dir: false,
                  size: 320,
                  modified_ms: Date.now(),
                },
              ],
      };
    },
    async readWorkspaceFileText(_wsId, path) {
      return {
        binary: false,
        text:
          path === "README.md"
            ? "# Frontend Web\n\n已接入 Oteam v1.0 四层架构与手机协同预览。\n"
            : `// ${path}\nexport const ready = true;\n`,
      };
    },
    async getWorkspaceGitStatus(wsId): Promise<StandaloneWorkspaceGitStatus> {
      if (wsId === "ws-be") {
        return {
          is_repo: true,
          git_available: true,
          branch: "main",
          upstream: null,
          ahead: 0,
          behind: 0,
          head_short: "7a12bc90",
          added: 0,
          removed: 0,
          files: [],
        };
      }
      return {
        is_repo: true,
        git_available: true,
        branch: "1.0",
        upstream: "origin/1.0",
        ahead: 1,
        behind: 0,
        head_short: "61860f60",
        added: 12,
        removed: 2,
        files: [
          {
            path: "README.md",
            status: "modified",
            staged: false,
            added: 2,
            removed: 1,
            orig_path: null,
          },
          {
            path: "src/Banner.tsx",
            status: "added",
            staged: false,
            added: 10,
            removed: 0,
            orig_path: null,
          },
        ],
      };
    },
    async getWorkspaceGitDiff(_wsId, path, staged = false): Promise<StandaloneWorkspaceGitDiff> {
      return {
        path,
        staged,
        truncated: false,
        binary: false,
        diff: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,3 +1,4 @@\n # Frontend Web\n-Old description.\n+已接入 Oteam v1.0 四层架构与手机协同。\n+支持电脑与手机同步审阅差异。`,
      };
    },
    async getGoalRepoGrants(groupId) {
      if (groupId !== "task-multi-repo-v1") {
        return {
          group_id: groupId,
          goal_revoked: false,
          repos: [],
          pending_requests: [],
        };
      }
      return structuredClone(repoGrants);
    },
    async revokeGoalRepoWrite(groupId, sourceId) {
      const target = repoGrants.repos.find((r) => r.source_id === sourceId);
      const written = target ? structuredClone(target.writes) : [];
      repoGrants = {
        ...repoGrants,
        repos: repoGrants.repos.map((r) =>
          r.source_id === sourceId
            ? { ...r, allowed_action: "read", revoked: false }
            : r,
        ),
      };
      return {
        group_id: groupId,
        source_id: sourceId,
        allowed_action: "read",
        revoked: false,
        revoked_at: null,
        written_files: written,
      };
    },
    async decideGoalWriteRequest(_groupId, requestId, approve) {
      const req = repoGrants.pending_requests.find(
        (r) => r.request_id === requestId,
      );
      if (!req) throw new Error("未找到该写入申请");
      req.status = approve ? "approved" : "rejected";
      req.decided_by = 1;
      req.decided_at = Math.floor(Date.now() / 1000);
      if (approve) {
        repoGrants.repos = repoGrants.repos.map((r) =>
          r.source_id === req.source_id
            ? { ...r, allowed_action: "write", revoked: false, revoked_at: null }
            : r,
        );
      }
      return structuredClone(req);
    },
    async publishControlledGoal() {
      return { target_id: `task-mobile-${Date.now()}` };
    },
  };
}
