# 本机验证手机 HTTPS 和加密中继

从 `octop-bot/` 运行。默认监听地址为 `127.0.0.1`，自动化使用同一台电脑上的 Chrome 模拟手机窗口。只有显式指定内网网卡才会向该网卡开放独立手机端口。现有 `octop run` 不会自动启用中继。

若只想通过真机核对流程，可用[隔离体验入口](phone-trial.md)，自动准备测试账号和固定原型。下文的手动启动方式会读取正常配置，包括环境中的 `OCTOP_DATABASE_*`。使用前先确认它们只指向选定的测试库。

## 自动验证

需要 Python 开发依赖、Dashboard 的 npm 依赖及本机 Chrome。测试自行建立隔离账号、临时数据库和临时证书，不配置系统信任。Chrome 使用一次性浏览器配置，只为本次 HTTPS 测试信任对应公钥。无需手动安装证书。

```sh
work="$(mktemp -d)"
env -u OCTOP_TEST_DATABASE_URL OCTOP_HOME="$work/home" \
  OTEAM_PHONE_BROWSER=chrome OTEAM_PHONE_EVIDENCE="$work/evidence" \
  uv run --frozen pytest -q tests/integration/test_remote_relay{,_site}.py
```

- 浏览器测试在桌面 API 新建“采购计划撤回”目标，用隔离模型替身生成待确认原型。手机窗口配对、刷新、点击叫停，桌面核对同一运行已停止，随后撤销设备。截图保存在 `$work/evidence/`，只记录待确认、已停止和撤销结果。
- 另测两台授权设备并发、反复重连及命令处理中断网后按原编号查件，拒绝错误来源、错误证书、管理接口、任意文件和带凭据的 URL。启动脚本测试用独立子进程验证桌面与手机端口分离。
- 未设置 `OTEAM_PHONE_BROWSER` 时跳过 Chrome 和独立启动脚本实测。没有前端依赖时，打包测试也会跳过。检查 pytest 显示的通过和跳过数量。

## 可选启动

使用**已经初始化且当前未被其他服务使用**的隔离 `OCTOP_HOME`，桌面 Dashboard 需已构建。准备浏览器信任且覆盖 IP 地址 `127.0.0.1` 的站点 PEM 证书与私钥。若没有可信证书，直接运行上面的自动验证。以下命令使用预先设置的 `OCTOP_HOME`、`PHONE_CERT` 和 `PHONE_KEY`。

```sh
assets="$(mktemp -d)"
node scripts/build_phone.mjs "$assets"
OCTOP_REMOTE_ACCESS=1 uv run --frozen python scripts/run_phone_relay.py \
  --assets "$assets" --cert "$PHONE_CERT" --key "$PHONE_KEY"
```

1. 打开桌面端 `http://127.0.0.1:18088/remote`，登录后选择有权操作的任务，生成一次性邀请。
2. 在同机的独立浏览器窗口打开 `https://127.0.0.1:18443/phone`，输入邀请码和设备名称。核对双方六位校验码及任务范围，在电脑批准。
3. 手机页显示“通过中继连接”后，刷新页面应恢复原授权。电脑撤销后，该设备不能继续读取任务。按 Ctrl+C 一并停止桌面和中继。

可用 `--desktop-port` 与 `--phone-port` 指定不同的本机端口。手机端口决定浏览器存储来源，更换端口可能需要重新配对。桌面进程会使用所选配置启动正常服务及数据库迁移，手动操作可能触发该环境配置的模型和工具。

## 可选真机试用

仅在受信任的局域网内使用。把 `PHONE_IP` 设为电脑选定网卡的内网 IPv4 地址。手机和电脑均需信任 `PHONE_CERT` 的证书链，证书需覆盖该 IP。使用内网 DNS 证书时追加 `--phone-name` 和对应的完整小写域名，该域名应能在手机解析到所选地址。不要跳过证书校验，不要转发桌面管理端口。

```sh
OCTOP_REMOTE_ACCESS=1 uv run --frozen python scripts/run_phone_relay.py \
  --assets "$assets" --cert "$PHONE_CERT" --key "$PHONE_KEY" --phone-bind "$PHONE_IP"
```

手机打开启动输出的 Phone 地址，或者在桌面生成邀请码后扫码。先用独立测试任务验证追加、确认和停止，锁屏 30 秒及 5 分钟后分别核对进度，再撤销设备并确认无法重连。切出局域网时，若没有已部署的远程接入服务，手机应显示断开，回到原网络后恢复。桌面和登记端口始终只监听本机。尚未用真机或外网验证此模式。

## 边界

独立构建仅含手机页面必需的 JS、CSS、清单和两张图标。中继只传输 TLS 数据。浏览器 TLS 在受限的手机站点终止，站点仅处理 `/phone`、上述五个静态文件和 `/api/remote/connect`。手机通道与桌面复用同一执行服务，桌面 JWT、管理入口和文件系统均不通过该端口转发。

本机登记使用进程启动时生成的双向 TLS 凭证，有效期一天，临时密钥文件加载后移除。12 条出站登记连接供 HTTP 和 WebSocket 共用，连接断开后补位，满载时拒绝新连接。中继不缓存或重发命令。日常长时间运行、远端中继部署、证书轮换、iOS 与 Android 真机以及移动网络性能均需另外验证。

## 分开运行电脑和中继

需要手机和电脑都能访问的专用网络，例如企业已有的内网。中继只接受一台电脑的双向 TLS 身份。给每台电脑单独配置中继与信任材料，勿复用面向整家公司的客户端 CA。以下方式无需向手机开放电脑的 HTTP 服务。没有现成专网与证书时，先跑上面的自动验证。

在中继机指定一个内网 IPv4 地址。登记站点证书应当覆盖该地址，默认端口为 18444。仅把电脑登记用的公开证书或其专属 CA 交给中继。手机站点的私钥始终留在电脑上。

```sh
OCTOP_REMOTE_ACCESS=1 uv run --frozen python scripts/phone_relay_server.py \
  --bind "$RELAY_IP" --cert "$REGISTER_CERT" --key "$REGISTER_KEY" \
  --computer-ca "$COMPUTER_CA"
```

在电脑上采用上述独立测试账号和手机资源目录。将手机站点域名解析到中继地址，对外仅使用独立的 18443 手机端口。登记端口应仅允许指定电脑访问。

```sh
OCTOP_REMOTE_ACCESS=1 uv run --frozen python scripts/run_phone_relay.py \
  --assets "$assets" --cert "$PHONE_CERT" --key "$PHONE_KEY" \
  --relay-host "$RELAY_IP" --phone-name "$PHONE_NAME" \
  --relay-ca "$REGISTER_CA" --computer-cert "$COMPUTER_CERT" --computer-key "$COMPUTER_KEY"
```

中继不载入账户、设备授权或任务库。断开电脑后不能独立处理命令。分进程回归在同机回环完成，见 `tests/integration/test_remote_split.py`。跨主机、切换网络、证书续期和公网运维仍需独立验证。本次未启动任何面向外部网络的监听。
