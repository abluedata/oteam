# plugin-ego-lite 0.6.1


插件源码统一在 Oteam 的 `octop-bot/plugins/plugin-ego-lite/` 维护。请在该目录执行下列命令，安装目录仅用于运行。
0.6.1 兼容 ego-browser 2.3.1 的标准错误输出。只有命令成功且两个输出流中合计只有一条有效的面板记录时，插件才会使用该结果。诊断日志不会传给面板。

小 O 用本机终端直接执行[官方 ego-browser Skill](https://lite.ego.app/document/zh/docs/custom-agent-harness)。插件在 Oteam 右侧显示同一任务的画面，提供接管、交还和预览授权。插件以 `hook` 类型加载，模型工具数为零。

## 启用

1. 在运行 Oteam 的桌面电脑上安装 ego-lite，完成初始设置。检查 `~/.agents/skills/ego-browser/SKILL.md` 并运行 `ego-browser skill`，确认结尾有 `[ego-browser:skill] end of guide`。
2. 运行 `./build.sh` 生成 `dist/plugin-ego-lite-0.6.1.zip`。打包不会替换当前插件。需要启用时，将 ZIP 安装到配套的 Oteam 实例，再重新发起浏览器任务。
3. 在浏览器工作台或右侧 ego-lite 面板中打开「管理页面授权」。管理员为小 O 添加入口，按需限定资源名称并选择「允许操作」。执行器加载时，Oteam 将本机官方 Skill 通过工作区接口同步到获授权的小 O 的技能目录，保留本地编辑。只读用户可以继续查看已有预览。
4. 在与小 O 的个人对话中发送「请用 ego-lite 打开已授权的测试入口，查询指定资源」。小 O 先读当版本的官方指南，再通过 `ego-browser nodejs` 自行创建和操作任务。命令需要审批时，请核对命令后按本机执行器的提示处理。

## 预览与接管

- Oteam 为每个用户、助手、对话和页面授权生成独立的 TaskSpace 名称。私聊中的小 O 会收到可操作入口的名称、地址、资源和对应的任务名。面板按名称发现任务，随后同时核对任务 ID、会话归属和授权版本。重启会丢弃临时绑定。
- 旧授权保持原范围。管理员明确重新授权后，同一任务内的普通步骤可以连续执行。面板仅在任务仍由助手控制、入口标签 p1 仍停留在授权地址、助手打开的新页签地址与入口完全相符时考虑自动显示。若限制了资源，页内还需有可见的 `data-resource`、只读输入框或单选下拉框 `name="resource"`，所有标识都须匹配。只比较同一来源无法证明授权。
- 旧服务或缺少核验依据时，同源新页签仍需手动确认预览。页签的地址或资源核验结果变化后，原自动确认失效。跨站跳转、用户自行打开的标签、可见的密码或一次性验证码输入框会隐藏画面。此检测无法识别所有敏感页面。
- 登录、验证码等操作请在本机 ego-lite 原生窗口进行。点击「人工接管」或等待小 O 主动移交。此时面板停止截图。完成后点击「交还小 O」。如果上一轮已结束，请在对话中告知小 O 继续。
- 「允许显示此标签页」只允许用户查看画面。小 O 通过官方 Skill 自行读取页面，内容可能进入模型服务和对话历史。Oteam 对权限变更、面板连接和控制权切换记事件，不记录逐次点击或页面内容。撤权后会拒绝后续面板访问，下一轮更新授权范围。插件无法拦截独立 Shell 命令或撤销已经发出的操作。生产写操作仍需单独确认。

## 按资源填写密码

在配套的 Oteam「管理页面授权」内为具有操作权限的 HTTPS 资源设置凭据。初次保存后保持关闭。逐个资源开启后，在右侧面板点击「填写密码」，核对后在本机窗口手动提交。插件只接受已绑定的活动入口标签，并在填写期间隐藏画面，无法确认目标时请人工接管。不会添加任何模型工具。

登录表单须使用同站 POST、唯一的可见密码框，以及与登记资源相同的 `data-resource` 标记，或可见只读输入框或单选下拉框 `name="resource"`。配置了用户名时需要唯一的用户名或邮箱框。跨站、跳转、验证码和手动接管期间拒绝填写。仅在支持私有 Unix 套接字的系统上启用此能力。凭据仅交给受信任的本地运行时与目标页面，目标页面的脚本仍能接触输入值。

## 离线验证

以下命令使用 Oteam dashboard 已安装的 jsdom 依赖、虚拟凭据、临时用户目录和模拟页面，不启动 ego-lite。按实际位置设置 `OTEAM_BOT`。

```sh
export OTEAM_BOT="$(cd ../.. && pwd)"
./build.sh
python3 -m unittest discover -v
check_file="$PWD/tests/check_oteam_autofill.py"
cd "$OTEAM_BOT"
uv run --no-sync python -m pytest -c pyproject.toml -p tests.conftest -p tests.integration.conftest --import-mode=importlib -q "$check_file"
```

## 本机浏览器验证

执行 `./验证Oteam工作台.command`。脚本使用临时 Oteam 数据库和本机回环模拟页，验证官方文件与工作区技能目录、原生和 ACP 提示、插件升级、画面、隐私遮挡、交还与撤权。测试程序直接执行官方 CLI，不调用外部模型或真实业务系统。可通过 `OTEAM_BOT` 指定 `octop-bot` 的路径。

当前 ZIP 只包含 `plugin.yaml`、`main.py` 和 `panel.js`。`tests/fixtures/legacy` 下的源码仅供旧版回归及升级测试使用。升级测试在内存中生成旧版 ZIP，清理历史安装包不影响测试。
