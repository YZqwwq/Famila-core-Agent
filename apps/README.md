# Famila 手机入口

手机安装原生壳，启动后在 WKWebView 或 Android WebView 打开配置的 HTTPS 根地址。聊天 HTML、样式与交互脚本由 mobile-web 提供。两个壳默认使用保留域名 famila.invalid，构建时替换成自己的入口域名。此版本面向一个持久 Agent 与一个使用者。

## 服务端

在项目根安装依赖并完成 Agent 构建。用 HDSI native 启动 Agent，给服务配置 FAMILA_API_TOKEN。在另一个进程的环境中设置下表各项后执行 `npm run mobile:web`。独立发布时也可只部署 mobile-web 目录，在该目录安装依赖并执行 `npm start`。要求 Node.js 20.19.5 或更高。

| 变量 | 用途 |
| --- | --- |
| FAMILA_AGENT_URL | 内部 Agent HTTP 来源，例如 http://127.0.0.1:4317 |
| FAMILA_API_TOKEN | 服务端专用，与 Agent 的 Bearer Token 一致 |
| FAMILA_MOBILE_ORIGIN | 手机浏览器实际使用的 HTTPS 来源，例如 https://chat.example.com，末尾无斜杠 |
| FAMILA_MOBILE_PASSWORD | 单用户独立随机访问口令，至少 16 个字符 |
| FAMILA_MOBILE_PORT | 本地监听端口，默认 4320 |

将外部 HTTPS 域名反向代理到回环监听地址，流式路由 /feed 关闭代理缓冲并允许长连接。首页即为现代通讯风格的对话页，最上方为 Famila 头像与名称，点击头像进入管理仪表盘（`/dashboard`），最下方为消息输入栏。进入对话与查看完整运行状态需要输入移动访问口令；服务使用基于口令签名的 HttpOnly、Secure、SameSite=Strict 会话 Cookie，有效期七天，移动服务重启后无需重复登录，也可在管理页手动退出。

SSR 一次查询读取最近 80 条聊天记录和同一快照的投递游标。WebView 从该游标订阅后续回复；锁屏恢复或切回前台时会自动增量补拉并重连。对话页支持自动增高输入、消息时间与日期分组、智能滚动与新消息提示、链接与基础代码排版、一键复制、顶部实时处理状态提示以及深色模式自适应。状态仪表盘在登录后自动局部刷新运行阶段、排队数、最近回复耗时拆解与后台任务列表。页面在前台使用 SSE，第一版没有系统推送。

## 原生壳

- iOS 使用 Xcode 打开 mobile-shell/ios/Famila.xcodeproj。构建设置 FAMILA_MOBILE_HOST 填服务域名（可含端口，无协议与路径），真机安装需要设置签名团队和可用的 bundle identifier。模拟器编译命令如下。
- Android 使用 Android Studio 导入 mobile-shell/android，或使用 JDK 17、Gradle 8.9 和 Android SDK 35 执行下列命令。两个壳均限制页面导航到配置的 HTTPS 来源。

```sh
xcodebuild -project apps/mobile-shell/ios/Famila.xcodeproj -scheme Famila -configuration Debug -destination 'generic/platform=iOS Simulator' FAMILA_MOBILE_HOST=chat.example.com CODE_SIGNING_ALLOWED=NO build
cd apps/mobile-shell/android
gradle :app:assembleDebug -PfamilaMobileHost=chat.example.com
```

## 验收

根目录构建后顺序执行 `npm run test:events`。其中 mobileChat 使用本机服务、确定性模型、远端 famila_test，验证会话登录、受保护的投递接口、SSR 转义、重复发送去重和按游标补收。真机需使用可信的 HTTPS 证书。

## 发布原生壳更新

服务器包目录为 `/srv/famila/mobile-releases`，可用 `FAMILA_MOBILE_RELEASE_DIR` 覆盖。发布工具与移动页面服务必须指向同一目录。首次安装需要包含更新检查功能的壳。壳启动后读取同源的 `/updates/android` 或 `/updates/ios`；尚未发布时返回 204，网络失败不影响聊天。版本号使用递增整数。

Android 构建 3 起，除启动时自动检查外，也可以在仪表盘的「客户端发布」中点「检查更新」。发现新版本后由 App 下载，用户确认后启动系统安装器。

Android 私有分发时用原签名密钥构建同包名 APK，通过 `-PfamilaBuild=2` 指定 versionCode。上传已签名 APK 后在服务器运行以下命令（将路径替换成真实包路径）。工具先写包再原子切换版本清单。客户端下载时核对大小、SHA-256、包名和构建号；系统安装器校验签名并请求安装确认。此流程针对直接分发的 APK，安装包对能访问该 HTTPS 入口的设备公开。首次安装旧客户端需要手动升级一次。

```sh
node apps/mobile-web/releases.cjs android 2 /path/to/signed-famila.apk
```

iOS 用 CURRENT_PROJECT_VERSION 配置构建号。将对应构建发布到 TestFlight 或 App Store 后发布 Apple 分发链接。当前发行方式由 iOS 客户端提示更新，再打开 Apple 分发页。

```sh
node apps/mobile-web/releases.cjs ios 2 https://testflight.apple.com/join/YOUR_INVITE
```

发布目录仅用于生成的清单和按哈希命名的 APK；服务没有网络上传接口。旧哈希可供正在下载的设备完成下载。
