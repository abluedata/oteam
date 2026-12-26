import opencodeIcon from "../../../assets/acp/opencode.svg";
import codebuddyIcon from "../../../assets/acp/codebuddy.png";
import anthropicIcon from "../../../assets/providers/anthropic.png";
import openaiIcon from "../../../assets/providers/openai.png";
import googleIcon from "../../../assets/providers/google.svg";
import moonshotIcon from "../../../assets/acp/moonshot.png";
import cursorIcon from "../../../assets/acp/cursor.png";
import piIcon from "../../../assets/acp/pi.png";
import qwenIcon from "../../../assets/acp/qwen.svg";
import geminiCliIcon from "../../../assets/acp/gemini-cli.svg";
import copilotIcon from "../../../assets/acp/github-copilot.svg";
import grokIcon from "../../../assets/acp/grok.svg";
import qoderIcon from "../../../assets/acp/qoder.svg";
import kiloIcon from "../../../assets/acp/kilo-code.svg";
import clineIcon from "../../../assets/acp/cline.svg";
import gooseIcon from "../../../assets/acp/goose.svg";
import devinIcon from "../../../assets/acp/devin.svg";
import kiroIcon from "../../../assets/acp/kiro.svg";
import vibeIcon from "../../../assets/acp/mistral-vibe.svg";
import customRunnerIcon from "../../../assets/providers/custom-provider.svg";

/** Built-ins are displayed in this order in the ACP grid and managed picker. */
const RUNNER_ICONS = {
  opencode: opencodeIcon,
  codebuddy: codebuddyIcon,
  claude_code: anthropicIcon,
  codex: openaiIcon,
  antigravity: googleIcon,
  kimi_code: moonshotIcon,
  cursor_cli: cursorIcon,
  pi: piIcon,
  qwen_code: qwenIcon,
  gemini_cli: geminiCliIcon,
  github_copilot: copilotIcon,
  grok: grokIcon,
  qoder: qoderIcon,
  kilo_code: kiloIcon,
  cline: clineIcon,
  factory_droid: customRunnerIcon,
  auggie: customRunnerIcon,
  goose: gooseIcon,
  devin: devinIcon,
  kiro: kiroIcon,
  mistral_vibe: vibeIcon,
};

export type BuiltinRunnerKey = keyof typeof RUNNER_ICONS;
export const BUILTIN_RUNNER_ORDER = Object.keys(RUNNER_ICONS);

export function isBuiltinRunner(key: string): key is BuiltinRunnerKey {
  return BUILTIN_RUNNER_ORDER.includes(key);
}

export function orderedRunners(runners: string[]): string[] {
  const enabled = new Set(runners);
  const builtins = BUILTIN_RUNNER_ORDER.filter((id) => enabled.has(id));
  const custom = runners
    .filter((id) => !isBuiltinRunner(id))
    .sort((left, right) => left.localeCompare(right));
  return [...builtins, ...custom];
}

/** Near-black marks on transparent. They need inverting on dark cards. */
const DARK_MARKS = new Set([
  "pi",
  "github_copilot",
  "grok",
  "kilo_code",
  "cline",
  "goose",
]);

export function runnerIconIsDark(key: string): boolean {
  return DARK_MARKS.has(key);
}

export function runnerIcon(key: string): string {
  return isBuiltinRunner(key) ? RUNNER_ICONS[key] : customRunnerIcon;
}

export function runnerLabelKey(key: string): string {
  return isBuiltinRunner(key) ? `acp.runner_${key}` : "acp.runner_custom";
}

export function runnerIntroKey(key: string): string {
  return isBuiltinRunner(key) ? `acp.intro_${key}` : "acp.intro_custom";
}

/** One-line install for the host that runs `octop`. Same text in every locale. */
export const RUNNER_INSTALL_COMMANDS: Partial<
  Record<BuiltinRunnerKey, string>
> = {
  opencode: "curl -fsSL https://opencode.ai/v2/install | bash",
  codebuddy: "curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash",
  claude_code: "curl -fsSL https://claude.ai/install.sh | bash",
  codex: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
  antigravity: "https://antigravity.google/docs/cli/acp",
  kimi_code: "curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash",
  cursor_cli: "curl https://cursor.com/install -fsS | bash",
  pi: "curl -fsSL https://pi.dev/install.sh | sh",
  qwen_code: "npm install -g @qwen-code/qwen-code@latest",
};

export function runnerInstallCommand(key: string): string | null {
  if (!isBuiltinRunner(key)) return null;
  return RUNNER_INSTALL_COMMANDS[key] ?? null;
}
