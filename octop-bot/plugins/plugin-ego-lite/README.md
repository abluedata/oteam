# plugin-ego-lite 0.6.2

插件源码统一在 Oteam 的 `octop-bot/plugins/plugin-ego-lite/` 维护。请在该目录执行下列命令，安装目录仅用于运行。
兼容 ego-browser 2.3.1 的标准错误输出。只有命令成功且两个输出流中合计只有一条有效的面板记录时，插件才会使用该结果。诊断日志不会传给面板。

小 O 和获授权的原生或托管助手用本机终端执行[官方 ego-browser Skill](https://lite.ego.app/document/zh/docs/custom-agent-harness)。插件通过 `hook` 提供预览、人工接管和页面转交，不注册模型工具。多助手协作需要配套的 Oteam 服务和客户端，单独更新 ZIP 不会给旧版服务增加协作接口。

## 启用

1. 在运行 Oteam 的桌面电脑上安装 ego-lite，完成初始设置。检查 `~/.agents/skills/ego-browser/SKILL.md` 并运行 `ego-browser skill`，确认结尾有 `[ego-browser:skill] end of guide`。
2. 运行 `uv run --no-sync python build.py` 生成 `dist/plugin-ego-lite-0.6.2.zip`，macOS 和 Linux 也可执行 `./build.sh`。打包不会替换当前插件。需要启用时，将 ZIP 安装到配套的 Oteam 实例，再重新发起浏览器任务。
3. 在浏览器工作台选择执行助手并打开「管理页面授权」。管理员为每位助手分别添加入口，按需限定资源名称并选择「允许操作」。运行中的助手获得操作权限时立即同步官方 Skill，未运行的助手在启动时同步。Oteam 会保留工作区内的本地编辑。仅查看可继续预览已连接的画面。若命令行或官方 Skill 缺失，或该助手已停用 Skill，授权页和空闲面板会提示具体原因。修复后点击「刷新」重新检查。
4. 在助手私聊中发送「请用 ego-lite 打开已授权的测试入口，查询指定资源」。助手先读当前版本的官方指南，再通过 `ego-browser nodejs` 创建和操作任务。Windows 安装后若服务尚未继承新 PATH，插件还会检查 `~/.local/share/ego/active_version_dir/ego-browser.exe`。本机命令仍需遵守执行器审批。

## 多助手协作

- **分头查**。在本人私有团队对话中指明各自的独立目标，或在提供 `ask_agent` 的私聊中让助手分工。主持人负责调度。每位成员只接收自己的授权清单，使用独立的 TaskSpace。侧栏或工作台可以切换同一对话下已连接的任务。工作台的对话跟随所选助手。共享对话、群聊、文本或文件派活不会因此取得页面授权。
- **接着做**。前一位助手停在需要交接的页面后，点击「转交页面」，选中另一位已获同一页面和资源操作权限的空闲助手，填写下一步并确认。只转交原页面和新指令，新建私聊，不复制对话历史、保存的凭据或弹窗确认。原面板绑定立即失效。页面本身可能含有登录状态或业务数据，请先核对。
- **没有转交入口时**。检查双方权限、运行及审批状态。任务只能有助手打开的一个入口标签，地址须完全一致，受限资源还需有可见、唯一匹配的资源标识。人工接管、敏感页面和含其他标签页的任务不可转交。服务重启后需重新建立绑定。

## 预览与接管

- Oteam 为每个用户、助手、对话和页面授权生成独立的 TaskSpace 名称。面板按名称发现任务，随后同时核对任务 ID、会话归属和授权版本。只有明确转交才会把同一任务绑定到另一位助手。
- 旧授权保持原范围。管理员明确重新授权后，同一任务内的普通步骤可以连续执行。面板仅在任务仍由助手控制、入口标签 p1 仍停留在授权地址、助手打开的新页签地址与入口完全相符时考虑自动显示。若限制了资源，页内还需有可见的 `data-resource`、只读输入框或单选下拉框 `name="resource"`，所有标识都须匹配。只比较同一来源无法证明授权。
- 旧服务或缺少核验依据时，同源新页签仍需手动确认预览。页签的地址或资源核验结果变化后，原自动确认失效。跨站跳转、用户自行打开的标签、可见的密码或一次性验证码输入框会隐藏画面。此检测无法识别所有敏感页面。
- 登录、验证码等操作请在本机 ego-lite 原生窗口进行。人工接管期间面板停止截图。「交还助手」只归还控制权。「交还并继续」在页面可用且原对话空闲时向原助手发送一次继续指令。新标签页需单独核对，可选「允许显示并继续」。
- 「允许显示此标签页」只允许用户查看画面。助手通过官方 Skill 自行读取页面，内容可能进入模型服务和对话历史。Oteam 对权限变更、面板连接和控制权切换记事件，不记录逐次点击或页面内容。撤权后会拒绝后续面板访问，下一轮更新授权范围。插件无法拦截独立 Shell 命令或撤销已经发出的操作。生产写操作仍需单独确认。

## 按资源填写密码

在配套的 Oteam「管理页面授权」内为具有操作权限的 HTTPS 资源设置凭据。初次保存后保持关闭。逐个资源开启后，在右侧面板点击「填写密码」，核对后在本机窗口手动提交。插件只接受已绑定的活动入口标签，并在填写期间隐藏画面，无法确认目标时请人工接管。不会添加任何模型工具。

登录表单须使用同站 POST、唯一的可见密码框，以及与登记资源相同的 `data-resource` 标记，或可见只读输入框或单选下拉框 `name="resource"`。配置了用户名时需要唯一的用户名或邮箱框。跨站、跳转、验证码和手动接管期间拒绝填写。仅在支持私有 Unix 套接字的系统上启用此能力。Windows 请使用人工接管完成登录。凭据仅交给受信任的本地运行时与目标页面，目标页面的脚本仍能接触输入值。

## 离线验证

以下命令使用 Oteam dashboard 已安装的 jsdom 依赖、虚拟凭据、临时用户目录和模拟页面，不启动 ego-lite。按实际位置设置 `OTEAM_BOT`。

```sh
export OTEAM_BOT="$(cd ../.. && pwd)"
./build.sh
uv run --no-sync python -m unittest discover -v
check_file="$PWD/tests/check_oteam_autofill.py"
cd "$OTEAM_BOT"
uv run --no-sync pytest -c pyproject.toml -p tests.conftest -p tests.integration.conftest --import-mode=importlib -q "$check_file"
```

## 本机浏览器验证

脚本使用临时 Oteam 数据库和本机回环模拟页，验证官方 Skill、原生和 ACP 提示、插件升级、独立成员任务、同页交接、预览、隐私遮挡、交还与撤权。脚本直接执行官方 CLI，不调用外部模型或真实业务系统。

Windows 在 `octop-bot` 目录的 PowerShell 中执行以下命令。macOS 也可在插件目录运行 `./验证Oteam工作台.command`。

```powershell
uv run --no-sync python plugins/plugin-ego-lite/build.py
$env:PYTHONPATH = "$PWD;$PWD\src;$PWD\plugins\plugin-ego-lite"
uv run --no-sync python -P plugins/plugin-ego-lite/verify_oteam.py
```

仅验证单个浏览器空间时，在上述命令末尾加 `--single-space`。仍会检查成员权限隔离、同页转交、弹窗授权和撤权，不会打开第二个空间或切换人工控制。macOS 可在 `octop-bot` 目录执行以下命令。

```sh
uv run --no-sync python plugins/plugin-ego-lite/build.py
PYTHONPATH="$PWD:$PWD/src:$PWD/plugins/plugin-ego-lite" uv run --no-sync python -P plugins/plugin-ego-lite/verify_oteam.py --single-space
```

当前 ZIP 只包含 `plugin.yaml`、`main.py` 和 `panel.js`。`tests/fixtures/legacy` 下的源码仅供旧版回归及升级测试使用。升级测试在内存中生成旧版 ZIP，清理历史安装包不影响测试。
