# Freefall 离线预演（MVP）

第一版从 Oteam CLI 发送文本给 Freefall brain，并等待同一 WebSocket
会话的任务结果。使用 Freefall 官方的 `fake:demo` 脚本提供器，结果是固定
的演示内容，不是实际执行了输入的任务。

## 手动试跑

使用 Python 3.12+ 和两个已准备好的环境。Freefall 上游验证提交是
`98e1c3279f3461b33b78219e845ab64a439cf6e6`。不用安装 Freefall.app，也不
授予录屏、麦克风或辅助功能权限。

在 Freefall 环境中启动 brain（建议干净的 Demo 配置）：

```sh
python -m freefall.cli serve --host 127.0.0.1 --port 8765 --provider fake:demo --decider local --stt fake:search
```

在应用此补丁的 Oteam 环境中：

```sh
octop freefall-preview '整理三条测试待办'
```

预期：`Freefall scripted dry run (no actions executed):`，随后是 Freefall
的完成摘要。端口不一致时，用 `--port` 指定同一端口。

## 边界

- 固定连接 IPv4 本机地址，禁用代理，握手确认 Demo 提供器和本地判定器后
  才发送输入。不会自动调用已配置的其他模型或服务。
- 只发送生成的空白图，不读取真实屏幕、麦克风、应用、项目文件或 Oteam
  对话。收到输入提案时只返回预演确认，收到审批请求一律拒绝。
- 不修改 Oteam 数据；不是小 o 对话框入口，不包含真实语音或真实桌面操作。
