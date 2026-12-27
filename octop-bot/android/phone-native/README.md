# Oteam 互联 · Android

[安装包下载页](https://oteam.ablue.top/android) · [1.0.0 APK](https://oteam.ablue.top/Oteam-Phone-1.0.0.apk) · [电脑配对与容量记录](../../docs/phone-cloud.md)

独立原生客户端使用 Java 和 Android Views，最低 Android 8.0，包名 `com.oteam.phone`。使用已有桌面端的授权任务协议。原有 `com.oteam.mobile` Capacitor 项目保持独立。应用没有通用远程桌面、文件浏览或账号登录入口。

- 在电脑端开启「允许手机跨网连接」并为选定任务创建邀请。手机内扫码、粘贴完整链接或打开经系统验证的 HTTPS 应用链接。发送前需确认设备名称，电脑核对六位码后批准。
- 客户端只访问固定的 `oteam.ablue.top` 中继，使用 AndroidKeyStore 生成不可导出的设备签名私钥。每次连线生成临时密钥。扫码只读取二维码，不上传视频或照片。切到后台后停止连接，回到前台自动恢复。应用内解除配对会清空本地身份，服务端授权需要由电脑撤销。
- 支持按权限查看任务、同步进度、追加或回复、处理确认请求、暂停、恢复和叫停。电脑要求另行核对修订内容时需回电脑确认。当前只展示最近 60 条消息，超长消息截断显示，超过 8 MiB 的任务快照请在电脑上查看。
- APK 与网页版的浏览器存储相互独立。该版本保存一个当前配对。

## 构建和签名

使用 JDK 17、Android SDK Platform 35、Build Tools 35.0.0、Node.js 及项目内固定版本的 Gradle Wrapper。无需全局更改 Java。部署 Mac 可使用下列缓存路径。

```sh
export JAVA_HOME="$(/usr/libexec/java_home -v 17)"
export ANDROID_HOME="$HOME/Library/Caches/Oteam-Android/sdk"
export GRADLE_USER_HOME="$HOME/Library/Caches/Oteam-Android/gradle"
./gradlew testReleaseUnitTest lintRelease assembleRelease
./release.sh
```

签名脚本使用 `OTEAM_SIGNING_DIR` 或 Mac 的 `~/Library/Application Support/Oteam-Signing/com.oteam.phone`，需要现有的 `release.p12` 和密码文件 `password`。妥善离线备份并限制访问。禁止提交或上传这两个文件。脚本会校验现有证书指纹、签名和 ZIP 对齐，输出 `build/distributions/Oteam-Phone-<version>.apk` 以及公开的摘要信息。它不会发布文件。更新时请同时递增 versionCode 和 versionName，保留原发行文件。

## 发布与核验

测试通过后，按签名脚本输出更新 `../../deploy/phone-worker/android.json`，确认包名、证书和版本。Worker 在发布时校验 APK 字节数与 SHA-256。构建目录被清除时可通过 `OTEAM_SIGNED_APK` 指向已核验的发行文件。若更新版本，先将 public 中上一版 APK 移到归档目录，避免一并发布。不要把其他文件或密钥复制到 public。

```sh
cd ../../deploy/phone-worker
npm ci
npm run deploy
TEST_ORIGIN=https://oteam.ablue.top npm run test:android
```

手机系统相机的应用链接关联由 `/.well-known/assetlinks.json` 提供。用 `adb shell pm get-app-links com.oteam.phone` 检查域名状态。即使系统未启用链接关联，应用内扫码仍可使用。

## 隔离联调

在 octop-bot 目录设置 `OTEAM_ANDROID_QA` 为一个空的私有临时目录，用 `uv run pytest -q --show-capture=no tests/manual/phone_android.py` 启动。仅使用临时身份、模拟任务和真实公网中继。目录中的 qr.png 和 link 是临时配对信息，勿分享或保留。手机请求配对后，在该目录的 check 文件写入手机显示的 6 位数字以匹配此临时主机。确认能查看任务，强制关闭应用再打开，点击叫停并确认。得到电脑端已停止的结果后在该目录创建空文件 revoke，检查手机回到配对页。结束时测试删除临时配对文件。
