# 采购计划撤回示例联调

在仓库根目录运行下列命令。需要 Bash、Git、uv、Node.js 18 以上、shasum，以及按仓库锁文件装好的 `octop-bot/.venv` 和 `octop-bot/dashboard/node_modules`。脚本离线使用已有依赖，只对本机回环地址发起 HTTP 请求。

```bash
bash docs/verification/oteam-control/contract-example/run.sh
```

每次运行都会用 `mktemp` 创建独立目录，路径打印在首行。脚本在临时 SQLite 中以固定的 `test_prototype_delivery.SAMPLE` 和 `Driver` 运行任务，验证原型确认、发起人单独授权、最终验收。它将三份示例文件写入两个新建的临时 Git 仓库，用 TypeScript 严格模式编译前端，并执行生成的 Python 测试。

输入、文件名、文件包及编译产物均有固定校验值。任一不符都会停止。模板或编译器变更时，先人工复核文件，再决定是否更新 `generate.py` 和 `reviewed.sha256`。

| 操作 | 预期结果 |
| --- | --- |
| 取消确认、前端状态不允许 | 均不发请求 |
| 匿名、非本人 | 各返回 403 |
| 提交错误版本 | 返回 409 |
| 本人确认撤回 | 返回 200，审批中 v1 变为已撤回 v2 |
| 使用旧版本、新版本重复撤回 | 各返回 409，状态和版本保持不变 |

通过时共 8 个场景、6 次 POST、1 次状态变更。证据目录保留 `evidence.log`、`results.json`、`bundle.json` 和 `SHA256SUMS`。进入该目录可执行 `shasum -a 256 -c SHA256SUMS` 复核。

本次验证连接生成的 TypeScript 函数、临时 HTTP 适配层和生成的 Python 函数。身份用测试标记模拟，采购记录保存在内存里。覆盖范围不含实际业务仓库、生产认证、数据库事务、模型调用、提交或发布。
