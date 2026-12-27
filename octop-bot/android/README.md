# Oteam Android App (`v1.1.0`)

本目录的五栏客户端支持扫码配对和账号登录。公网[下载页](https://oteam.ablue.top/android)默认提供[五栏版 1.1.0](https://oteam.ablue.top/Oteam-Mobile-1.1.0.apk)，同时保留[原生任务客户端](phone-native/README.md)。

## 扫码配对

在电脑「手机互联」生成邀请，手机选择「扫码配对」，扫码或粘贴完整链接并核对两端校验码。公网配对必须保留完整链接。默认个人设备会同步可访问的会话、助手和任务。受限设备只显示共享项目。

- 在「消息 → 助手」选择助手，发送首条消息后自动进入新会话。在「会话」继续已有个人对话。群聊只读。
- 「看板」处理获准的任务操作，「更多」管理设备。浏览工作区文件和 Git 差异需使用账号登录，扫码配对不包含文件权限。
- 构建 Android 网页资源后，在 octop-bot 下运行 `OTEAM_MOBILE_BROWSER=chrome uv run pytest tests/integration/test_mobile_shell.py -q`，验证隔离账号配对、助手新聊、续聊及导航。

## 账号登录

基于 **Capacitor 7 + React 18 + Vite + TypeScript** 的 Oteam 手机协同 Android 客户端，已与 `1.0` 桌面端四层架构完全对齐：

- **消息**：协调层，同步个人助手小 O、协作群聊与带审批态的发布任务消息；支持快捷发布受控任务。
- **会话**：执行层，按「最近」和「工作区（含 Git worktree）」汇总 Codex、Claude Code、Antigravity 与 Oteam 本地会话，对话内标注每轮模型与思考强度，支持原地续聊、中断输出、新建会话与跳转对应工作区（严格零审批态）。
- **工作区**：资源层，直接浏览电脑已登记工作区的目录文件、代码预览、Git 变更列表与逐行差异，并可一键跳回该工作区会话。
- **看板**：审批与管理层，集中处理待审批受控任务、原型决策与叫停；任务详情内嵌**代码仓按仓授权与写入清单**，支持手机审批被拦截的只读仓写入申请以及按单仓撤回写权限并查看已写清单回执。
- **更多**：收纳发布任务、电脑空间切换、深浅色主题、配对码与本机设备状态。

## 本地开发与浏览器预览

```bash
cd octop-bot/android
npm install
npm run dev
```

打开浏览器切换手机视口即可直接预览（登录页提供「进入本地界面预览」按钮，无需连后端即可体验四层导航、会话、工作区差异以及多仓审批与撤权回执）。

## 同步原生工程与打包 APK

构建五栏版需要 JDK 21、Android SDK Platform 35 和 Build Tools 35.0.0。先安装前端与手机端依赖，随后同步页面和插件。Gradle Wrapper 会校验 8.11.1 发行包的 SHA-256。

```bash
cd octop-bot/android
npm ci --prefix ../dashboard
npm ci
npm run cap:sync
cd android
./gradlew assembleDebug
```

Windows PowerShell 在最后一步运行 `.\gradlew.bat assembleDebug`。验证发行构建时，运行 `./gradlew testReleaseUnitTest lintRelease assembleRelease`。发行签名单独处理。

编译后的测试安装包输出至 `octop-bot/android/android/app/build/outputs/apk/debug/app-debug.apk`。

## 五栏版发布

使用 Release 构建并以项目发行证书签名。核对签名和版本后，将已签名文件保存在 `android/app/build/distributions/Oteam-Mobile-1.1.0.apk` 或设置 `OTEAM_MOBILE_APK`。下载页构建时按 `deploy/phone-worker/mobile.json` 校验五栏版，按 `android.json` 校验原生任务版。两者包名分别为 `com.oteam.mobile` 和 `com.oteam.phone`，可同时安装。
