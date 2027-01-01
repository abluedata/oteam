# ACP (Agent Client Protocol)

Octop integrates [ACP](https://agentclientprotocol.com/) in two directions:

| Direction | ACP server | ACP client | Typical use |
|-----------|------------|------------|-------------|
| **Inbound** | Octop (`octop acp`) | Zed, OpenCode, … | External IDE drives your Octop agent |
| **Outbound** | OpenCode, CodeBuddy, … | Octop (`acp_runner` tool) | Octop agent delegates coding tasks |

Both use **stdio** JSON-RPC today. Octop does not expose an HTTP ACP endpoint.

---

## Dashboard: outbound runners

As an administrator, open **ACP** (`/acp`). The page looks for supported CLIs on the machine running Oteam. Discovery only checks executable paths. It does not launch or enable any agents.

Choose one or more agents to connect. Oteam starts each selected runner and opens an isolated ACP session without sending a prompt. If the runner asks for sign-in, run the displayed command on that machine and check again. A successful session confirms the runner accepted the connection. Some providers check account access or quota only when you send the first message.

Connecting a runner enables it for your account. You can use a managed expert for that runner without changing the global execution engine or enabling delegation for other experts.

### What is global vs per-agent

| Setting | Scope | Stored in |
|---------|--------|-----------|
| Runner cards (command, args, enabled, …) | **Per user** — shared by all your agents | `settings` table (`acp_runners:user:{id}`) |
| **Enable acp_runner tool** toggle | **Per agent** | Agent `config_json.acp.tool_enabled` |

Legacy per-agent `config_json.acp.runners` is migrated to the user-global store on first load.

### Built-in runners

| ID | Command | Args |
|----|---------|------|
| `opencode` | `opencode` | `acp` |
| `codebuddy` | `codebuddy` | `--acp` |
| `claude_code` | `npx` | `-y`, `@agentclientprotocol/claude-agent-acp` |
| `codex` | `npx` | `-y`, `@agentclientprotocol/codex-acp` |
| `kimi_code` | `kimi` | `acp` |
| `cursor_cli` | `cursor-agent` | `acp` |
| `pi` | `npx` | `-y`, `pi-acp` |
| `qwen_code` | `qwen` | `--acp` |
| `antigravity` | `agy` | `acp` |
| `gemini_cli` | `gemini` | `--acp` |
| `github_copilot` | `copilot` | `--acp` |
| `grok` | `grok` | `agent`, `stdio` |
| `qoder` | `qodercli` | `--acp` |
| `kilo_code` | `kilo` | `acp` |
| `cline` | `cline` | `--acp` |
| `factory_droid` | `droid` | `exec`, `--output-format`, `acp` |
| `auggie` | `auggie` | `--acp` |
| `goose` | `goose` | `acp` |
| `devin` | `devin` | `acp` |
| `kiro` | `kiro-cli` | `acp` |
| `mistral_vibe` | `vibe-acp` | — |

Install the CLI on the host where `octop run` executes. Put it on `PATH` or configure an absolute path in the runner drawer. The drawer shows platform-specific installation instructions from the [runner catalog](../src/octop/infra/agents/settings/acp_catalog.py). Its protocol probe checks only `initialize`.

Claude Code and Pi use `npx`, which may download the adapter on first connection. The default Codex runner first looks for an installed `codex-acp`. On Windows it can also use the adapter installed alongside the npm Codex CLI when its command shim is missing. Otherwise it uses a pinned adapter version through `npx --prefer-offline`. Install Node.js and the agent's CLI on the host. Qwen Code requires Node.js 20+.

You can disable a built-in runner and keep its ID. Use **Add runner** to add a custom command.

### Enable delegation in chat

1. Configure and enable at least one runner on `/acp`.
2. Accept the prompt to apply external agent collaboration across all your experts, or switch agent in the top bar and turn on **Enable acp_runner tool** for individual agents.
3. In chat, ask the agent to use `acp_runner`, or let it delegate when appropriate.

### `acp_runner` tool workflow

```text
action=list              → enabled runners and session state
action=start             → new session: runner + message (+ optional cwd)
action=message           → continue session
action=respond           → answer [permission_required] with exact option id
action=status            → session open / waiting for permission
action=close             → end session
```

Example user message:

```text
Use acp_runner: action=start, runner=opencode, message=find the README in the workspace and summarize it.
```

Permission prompts from the external agent appear in chat; pick an option or instruct the agent to call `action=respond` with the option id.

After changing global runners, Octop reloads your agents automatically. Changing only `tool_enabled` reloads that agent.

---

## CLI: inbound — expose Octop as an ACP server

Let external clients (e.g. Zed) use an Octop agent as their coding agent:

```bash
octop acp --agent main
```

| Option | Description |
|--------|-------------|
| `--agent ID` | Agent to expose (default: CLI `default_agent` or first agent) |
| `--debug` | Log to stderr |

This starts a **standalone** `OctopServer` (reads `~/.octop`), boots the agent, and speaks ACP on stdin/stdout. It does **not** require `octop run` to be running; it is a separate process.

Pin the default agent for convenience:

```bash
octop user login --username you
# set default_agent in ~/.octop/cli_state.json, or:
octop --agent main acp
```

### Zed example

`~/.config/zed/settings.json`:

```json
{
  "agent_servers": {
    "Octop": {
      "command": "octop",
      "args": ["acp", "--agent", "main"],
      "env": {}
    }
  }
}
```

From a dev checkout:

```json
{
  "agent_servers": {
    "Octop": {
      "command": "uv",
      "args": ["run", "octop", "acp", "--agent", "main"],
      "env": {}
    }
  }
}
```

Create an agent thread in Zed and prompt as usual. Sessions map to `thread_id`; the agent workspace remains under `~/.octop/agents/<agent_id>/`.

---

## HTTP API

Interactive docs: `/api/docs` (tag **agents**).

### Global runners (current user)

| Method | Path | Body |
|--------|------|------|
| `GET` | `/api/acp` | — |
| `POST` | `/api/acp/detect` | Admin only. Returns installed built-ins with path and enabled state. |
| `POST` | `/api/acp/connect` | Admin only. Send `{ "runners": ["codex", "gemini_cli"] }`. Each result is `connected`, `needs_login` or `failed`. |
| `PUT` | `/api/acp` | `{ "runners": { "<id>": { … } } }` |
| `GET` | `/api/acp/{runner_name}` | — |
| `PUT` | `/api/acp/{runner_name}` | runner object |
| `DELETE` | `/api/acp/{runner_name}` | custom runners only |

### Per-agent tool toggle

| Method | Path | Body |
|--------|------|------|
| `GET` | `/api/agents/{agent_id}/acp` | returns global `runners` + agent `tool_enabled` |
| `PUT` | `/api/agents/{agent_id}/acp` | `{ "tool_enabled": bool, "runners": …? }` — `runners` optional, updates global |
| `PUT` | `/api/agents/{agent_id}/acp/tool` | `{ "tool_enabled": bool }` only |
| `PUT` | `/api/acp/tool/all` | `{ "tool_enabled": bool }` — batch-updates all solo experts owned by the caller |

Runner shape:

```json
{
  "enabled": true,
  "command": "opencode",
  "args": ["acp"],
  "env": {},
  "trusted": true,
  "tool_parse_mode": "update_detail",
  "stdio_buffer_limit_bytes": 52428800
}
```

---

## Prerequisites

- **octop-harness `[acp]` extra** — pulls in `agent-client-protocol` (included in the Octop wheel dependency on octop-harness).
- **Outbound:** install external CLIs (`opencode`, `codebuddy`, …) on the machine running `octop run`.
- **Inbound:** agent must start successfully (provider + model configured).

---

## Troubleshooting

| Symptom | Likely cause |
|---------|----------------|
| Runner missing on some agents | Upgrade to user-global runners; open `/acp` once or `GET /api/acp` to trigger migration |
| `acp_runner` lists runner but start fails with “Unknown runner” | Restart `octop run` after adding a custom runner (ACP service cache is process-wide) |
| External runner returns no text | Check CLI auth/quota (e.g. `codebuddy auth status`) |
| `octop acp` fails immediately | Agent not running or invalid `--agent`; create/start agent in dashboard first |
| Command not found | Use absolute path in runner `command` if `PATH` for the server process differs from your shell |
| Kimi Code fails to start | Install [kimi-code](https://github.com/MoonshotAI/kimi-code) and run `kimi` login on the host |
| Cursor CLI fails to start | Install Cursor CLI; run `cursor-agent login` or set `CURSOR_API_KEY` |
| Pi runner fails to start | Requires Node.js for `npx -y pi-acp`; ensure network access for first npm fetch |
| Qwen Code fails to start | Requires Node.js 20+ for `npm install -g @qwen-code/qwen-code`; configure qwen auth on the host |

---

## Related

- Dashboard: `/acp`
- CLI: `octop acp --help`
- OpenAPI: `/api/docs`
- Harness implementation: `octop-harness` → `octop_harness.acp` (server + `acp_runner` tool)
