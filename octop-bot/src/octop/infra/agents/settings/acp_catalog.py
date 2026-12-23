"""Local ACP launch definitions shared by discovery, configuration and host probes."""

from __future__ import annotations

from dataclasses import dataclass

from octop.infra.agents.settings.codex_launch import CODEX_ACP_ARGS

_PLATFORMS = ("linux", "darwin", "win32")


@dataclass(frozen=True)
class _PlatformScript:
    script: str
    auto: bool


@dataclass(frozen=True)
class RunnerSpec:
    command: str
    args: tuple[str, ...]
    requires: tuple[str, ...]
    docs_url: str
    label_zh: str
    label_en: str
    scripts: dict[str, _PlatformScript]
    login: str = ""
    binary: str = ""

    @property
    def cli(self) -> str:
        """An adapter such as npx is not evidence that the agent itself is installed."""
        return self.binary or (self.requires[0] if self.requires else self.command)


def _posix(script: str, *, auto: bool = True) -> _PlatformScript:
    return _PlatformScript(script=script, auto=auto)


def _win(script: str, *, auto: bool = True) -> _PlatformScript:
    return _PlatformScript(script=script, auto=auto)


def _npm(package: str) -> dict[str, _PlatformScript]:
    return {plat: _PlatformScript(f"npm install -g {package}", auto=True) for plat in _PLATFORMS}


ACP_RUNNERS: dict[str, RunnerSpec] = {
    "opencode": RunnerSpec(
        login="opencode auth login",
        command="opencode",
        args=("acp",),
        requires=(),
        docs_url="https://opencode.ai/docs",
        label_zh="OpenCode",
        label_en="OpenCode",
        scripts={
            "linux": _posix("curl -fsSL https://opencode.ai/v2/install | bash"),
            "darwin": _posix("curl -fsSL https://opencode.ai/v2/install | bash"),
            "win32": _win(
                "# OpenCode 2 has no PowerShell installer.\n"
                "# Install inside WSL:\n"
                "#   curl -fsSL https://opencode.ai/v2/install | bash\n"
                "# Or download the Windows zip from\n"
                "# https://github.com/anomalyco/opencode/releases\n"
                "# and put opencode.exe on PATH.",
                auto=False,
            ),
        },
    ),
    "codebuddy": RunnerSpec(
        command="codebuddy",
        args=("--acp",),
        requires=(),
        docs_url="https://www.codebuddy.cn/docs/cli/installation",
        label_zh="WorkBuddy / CodeBuddy",
        label_en="WorkBuddy / CodeBuddy",
        scripts={
            "linux": _posix("curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash"),
            "darwin": _posix("curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash"),
            "win32": _win("irm https://www.codebuddy.cn/cli/install.ps1 | iex"),
        },
    ),
    "claude_code": RunnerSpec(
        command="npx",
        args=("-y", "@agentclientprotocol/claude-agent-acp"),
        requires=("claude",),
        docs_url="https://code.claude.com/docs/en/setup",
        label_zh="Claude Code",
        label_en="Claude Code",
        scripts={
            "linux": _posix(
                "curl -fsSL https://claude.ai/install.sh | bash\n"
                "# ACP starts with: npx -y @agentclientprotocol/claude-agent-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
            "darwin": _posix(
                "curl -fsSL https://claude.ai/install.sh | bash\n"
                "# ACP starts with: npx -y @agentclientprotocol/claude-agent-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
            "win32": _win(
                "irm https://claude.ai/install.ps1 | iex\n"
                "# ACP starts with: npx -y @agentclientprotocol/claude-agent-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
        },
    ),
    "codex": RunnerSpec(
        login="codex login",
        command="npx",
        args=CODEX_ACP_ARGS,
        requires=("codex",),
        docs_url="https://developers.openai.com/codex/cli",
        label_zh="Codex",
        label_en="Codex",
        scripts={
            "linux": _posix(
                "curl -fsSL https://chatgpt.com/codex/install.sh | sh\n"
                "# ACP starts with: npx -y @agentclientprotocol/codex-acp\n"
                "# Or pre-install: npm install -g @agentclientprotocol/codex-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
            "darwin": _posix(
                "curl -fsSL https://chatgpt.com/codex/install.sh | sh\n"
                "# ACP starts with: npx -y @agentclientprotocol/codex-acp\n"
                "# Or pre-install: npm install -g @agentclientprotocol/codex-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
            "win32": _win(
                "irm https://chatgpt.com/codex/install.ps1 | iex\n"
                "# ACP starts with: npx -y @agentclientprotocol/codex-acp\n"
                "# Or pre-install: npm install -g @agentclientprotocol/codex-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
        },
    ),
    "antigravity": RunnerSpec(
        login="agy acp --login",
        command="agy",
        args=("acp",),
        requires=(),
        docs_url="https://antigravity.google/docs/cli/acp",
        label_zh="Antigravity",
        label_en="Antigravity",
        scripts={
            "linux": _posix("curl -fsSL https://antigravity.google/cli/install.sh | bash"),
            "darwin": _posix("curl -fsSL https://antigravity.google/cli/install.sh | bash"),
            "win32": _win("irm https://antigravity.google/cli/install.ps1 | iex"),
        },
    ),
    "kimi_code": RunnerSpec(
        login="kimi login",
        command="kimi",
        args=("acp",),
        requires=(),
        docs_url="https://www.kimi.com/code/docs/en/kimi-code-cli/guides/getting-started.html",
        label_zh="Kimi Code",
        label_en="Kimi Code",
        scripts={
            "linux": _posix("curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash"),
            "darwin": _posix("curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash"),
            "win32": _win("irm https://code.kimi.com/kimi-code/install.ps1 | iex"),
        },
    ),
    "cursor_cli": RunnerSpec(
        binary="cursor-agent",
        login="agent login",
        command="agent",
        args=("acp",),
        requires=(),
        docs_url="https://cursor.com/docs/cli/installation",
        label_zh="Cursor CLI",
        label_en="Cursor CLI",
        scripts={
            "linux": _posix("curl https://cursor.com/install -fsS | bash"),
            "darwin": _posix("curl https://cursor.com/install -fsS | bash"),
            "win32": _win("irm 'https://cursor.com/install?win32=true' | iex"),
        },
    ),
    "pi": RunnerSpec(
        command="npx",
        args=("-y", "pi-acp"),
        requires=("pi",),
        docs_url="https://pi.dev/docs/latest/quickstart",
        label_zh="Pi",
        label_en="Pi",
        scripts={
            "linux": _posix(
                "curl -fsSL https://pi.dev/install.sh | sh\n"
                "# ACP starts with: npx -y pi-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
            "darwin": _posix(
                "curl -fsSL https://pi.dev/install.sh | sh\n"
                "# ACP starts with: npx -y pi-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
            "win32": _win(
                "irm https://pi.dev/install.ps1 | iex\n"
                "# ACP starts with: npx -y pi-acp\n"
                "# Install Node.js if npx is not on PATH."
            ),
        },
    ),
    "qwen_code": RunnerSpec(
        command="qwen",
        args=("--acp",),
        requires=(),
        docs_url="https://github.com/QwenLM/qwen-code",
        label_zh="Qwen Code",
        label_en="Qwen Code",
        scripts={
            "linux": _posix(
                "npm install -g @qwen-code/qwen-code@latest\n"
                "# Requires Node.js 20+. Install Node.js if npm is not on PATH."
            ),
            "darwin": _posix(
                "npm install -g @qwen-code/qwen-code@latest\n"
                "# Requires Node.js 20+. Install Node.js if npm is not on PATH."
            ),
            "win32": _win(
                "npm install -g @qwen-code/qwen-code@latest\n"
                "# Requires Node.js 20+. Install Node.js if npm is not on PATH."
            ),
        },
    ),
    "gemini_cli": RunnerSpec(
        command="gemini",
        args=("--acp",),
        requires=(),
        docs_url="https://github.com/google-gemini/gemini-cli",
        label_zh="Gemini CLI",
        label_en="Gemini CLI",
        scripts=_npm("@google/gemini-cli"),
    ),
    "github_copilot": RunnerSpec(
        command="copilot",
        args=("--acp",),
        requires=(),
        docs_url="https://github.com/github/copilot-cli",
        label_zh="GitHub Copilot",
        label_en="GitHub Copilot",
        scripts=_npm("@github/copilot"),
        login="copilot login",
    ),
    "grok": RunnerSpec(
        command="grok",
        args=("agent", "stdio"),
        requires=(),
        docs_url="https://www.npmjs.com/package/@xai-official/grok",
        label_zh="Grok",
        label_en="Grok",
        scripts=_npm("@xai-official/grok"),
        login="grok login",
    ),
    "qoder": RunnerSpec(
        command="qodercli",
        args=("--acp",),
        requires=(),
        docs_url="https://www.npmjs.com/package/@qoder-ai/qodercli",
        label_zh="Qoder",
        label_en="Qoder",
        scripts=_npm("@qoder-ai/qodercli"),
        login="qodercli login",
    ),
    "kilo_code": RunnerSpec(
        command="kilo",
        args=("acp",),
        requires=(),
        docs_url="https://github.com/Kilo-Org/kilocode",
        label_zh="Kilo Code",
        label_en="Kilo Code",
        scripts=_npm("@kilocode/cli"),
        login="kilo auth login",
    ),
    "cline": RunnerSpec(
        command="cline",
        args=("--acp",),
        requires=(),
        docs_url="https://github.com/cline/cline",
        label_zh="Cline",
        label_en="Cline",
        scripts=_npm("cline"),
    ),
    "factory_droid": RunnerSpec(
        command="droid",
        args=("exec", "--output-format", "acp"),
        requires=(),
        docs_url="https://www.npmjs.com/package/droid",
        label_zh="Factory Droid",
        label_en="Factory Droid",
        scripts=_npm("droid"),
    ),
    "auggie": RunnerSpec(
        command="auggie",
        args=("--acp",),
        requires=(),
        docs_url="https://github.com/augmentcode/auggie",
        label_zh="Auggie",
        label_en="Auggie",
        scripts=_npm("@augmentcode/auggie"),
        login="auggie auth login",
    ),
    "goose": RunnerSpec(
        command="goose",
        args=("acp",),
        requires=(),
        docs_url="https://goose-docs.ai/docs/getting-started/installation",
        label_zh="Goose",
        label_en="Goose",
        scripts={
            "linux": _posix(
                "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh"
                " | CONFIGURE=false bash"
            ),
            "darwin": _posix(
                "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh"
                " | CONFIGURE=false bash"
            ),
            "win32": _win(
                "# Follow https://goose-docs.ai/docs/getting-started/installation", auto=False
            ),
        },
        login="goose configure",
    ),
    "devin": RunnerSpec(
        command="devin",
        args=("acp",),
        requires=(),
        docs_url="https://docs.devin.ai/cli",
        label_zh="Devin",
        label_en="Devin",
        scripts={
            "linux": _posix("curl -fsSL https://cli.devin.ai/install.sh | bash"),
            "darwin": _posix("curl -fsSL https://cli.devin.ai/install.sh | bash"),
            "win32": _win("irm https://static.devin.ai/cli/setup.ps1 | iex"),
        },
    ),
    "kiro": RunnerSpec(
        command="kiro-cli",
        args=("acp",),
        requires=(),
        docs_url="https://kiro.dev/docs/cli",
        label_zh="Kiro",
        label_en="Kiro",
        scripts={
            "linux": _posix("curl -fsSL https://cli.kiro.dev/install | bash"),
            "darwin": _posix("curl -fsSL https://cli.kiro.dev/install | bash"),
            "win32": _win("# Follow https://kiro.dev/docs/cli", auto=False),
        },
        login="kiro-cli login",
    ),
    "mistral_vibe": RunnerSpec(
        command="vibe-acp",
        args=(),
        requires=(),
        docs_url="https://docs.mistral.ai/vibe/code/cli/install-setup",
        label_zh="Mistral Vibe",
        label_en="Mistral Vibe",
        scripts={
            "linux": _posix("curl -LsSf https://mistral.ai/vibe/install.sh | bash"),
            "darwin": _posix("curl -LsSf https://mistral.ai/vibe/install.sh | bash"),
            "win32": _win("uv tool install --python 3.14 mistral-vibe"),
        },
        login="vibe",
    ),
}
