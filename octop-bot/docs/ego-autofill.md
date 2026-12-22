# EgoLite 按资源填写密码

## 使用

使用支持此功能的 Oteam 后端、客户端和 plugin-ego-lite 0.5.0。在 Mac 或 Linux 上，插件通过当前系统用户的私有 Unix 套接字接收一次填写所需的凭据。旧版插件和不支持此通道的系统仍可预览和接管，不会尝试填写。

1. 管理员在「管理页面授权」为助手添加 HTTPS 入口，填写具体资源名称，授予「可操作」权限。同一入口可以绑定多个不同资源。
2. 助手所有者在该资源下点击「设置凭据」，核对地址与资源，输入密码及可选用户名，点击「加密保存」。首次保存后开关保持关闭。只为可信的页面配置凭据，勿在对话中发送密码。
3. 按需开启该资源的「密码自动填写」。可随时关闭、更换或删除。一条记录只用于当前用户、助手、页面、资源和授权版本。撤销操作权限会删除记录，授权版本变化会让原记录失效。
4. 在小 O 私聊中打开已授权页面。符合条件的登录表单会保持隐藏。核对资源后点击「填写密码」，到本机 ego-lite 窗口核对并手动提交。打开页面、轮询和刷新都不会触发填写。插件不执行登录，不处理验证码。
5. 若页面未提供可核验的资源标识、登录页发生跳转或需要人工操作，请选择「人工接管」。接管期间不会填写。

## 校验与边界

- 仅允许会话中由助手打开的活动入口标签 p1。地址按浏览器规范化后完整匹配，包括端口、路径和锚点。拒绝其他标签页、跨站表单、非 POST 表单、嵌套文档、多个密码框、已有密码、验证码和注册表单。
- 插件在写入时核对表单或其祖先的 `data-resource`，或可见的 `name="resource"` 只读输入框或单选下拉框。所有标识必须与授权的资源完全相同。没有可靠标识时不凭页面标题或同站地址猜测。配置了用户名时须有唯一的用户名或邮箱框，已有值必须一致。
- 浏览器会收到填写的值。页面脚本、浏览器进程和获准操作该浏览器的其他本机程序需要可信。插件不主动截取登录画面，不通过模型工具、命令行参数、脚本源码或聊天记录传送密码。它无法约束网站自身的事件处理或其他独立进程。
- Oteam 使用独立用途的 Fernet 密钥加密记录，密钥和密文由同一主机 SecretRepo 管理。应保护数据库、备份和主机账户。此设计无法抵御同时取得数据库和密钥的人。凭据管理请求仅支持 HTTPS 或本机回环连接。代理与调试工具不应记录请求体。

## 主机接口

- `GET /api/browser/ego/catalog` 只向可操作该资源的助手所有者返回是否已保存、是否已开启。没有凭据读取接口。
- `PUT /api/browser/ego/credentials/{page_id}?agent_id=…` 传入授权版本和开关，设置或更换时一并传入密码及可选用户名。省略凭据时仅改变开关。`DELETE` 携带相同标识和授权版本删除记录。
- `POST /api/browser/ego/bindings/{sid}/autofill` 只接受当前 `control_epoch`。主机在会话锁下验证控制权和授权，在插件定位表单后再次核对。成功后使旧请求失效。插件必须声明 `secure_fill_protocol = 1` 并提供 `fill_credentials`。输出仅含成功标志，审计仅保留动作和状态等元数据。

## 离线验证

在 octop-bot 运行以下命令。插件仓库的 README 另有使用离线 DOM 和临时 Oteam 实例的跨项目验证命令。

```sh
uv run --no-sync pytest -q tests/unit/test_browser_autofill.py tests/integration/test_browser_autofill_api.py tests/unit/test_browser_bindings.py tests/unit/test_browser_policy.py tests/integration/test_browser_control.py tests/integration/test_browser_catalog.py
cd dashboard
./node_modules/.bin/vitest run src/components/BrowserWorkspace
```
