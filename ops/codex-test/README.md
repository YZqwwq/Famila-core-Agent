# 东京测试 Codex 执行器

## 调用路径

本机 native HDSI 开启情景行动，用测试应用角色连接东京 PostgreSQL 的 `famila_test`。仅当显式配置私有 Unix socket 时注册三个动作。生产环境不注册；执行器无需数据库连接或凭证。

- `dispatch_codex` 受理目标、交付物和验收要求，按情景行动的幂等键生成任务 ID，持久化后立即返回。
- `list_codex` 返回在途任务和最后一次真实回执。
- `cancel_codex` 持久登记停止意图，立即尝试通知远端。若断线，恢复连接后补送。用户消息本身不会取消任务。

本地适配器通过 SSH 转发的 Unix socket 与监督服务通信。远端校验任务 ID 和指令摘要；按修订号重放回执。本机复用 TaskCoordinator 的事务同时追加历史与 agent_result。事件池满时，修订号停在已提交位置。取消一个尚未在远端启动的任务会留下终态记录。已有终态优先，不重复派发或追认取消。

## 入池内容与权限

领取任务、保存快照并启动、定期进展、疑似停滞与恢复、等待权限、成功、失败及取消分别生成关联原请求的事件。进展仅供法弥拉决策。默认每 60 秒报告；明确观察到命令开始后，连续 120 秒无事件、子进程 CPU 或读写计数变化才报告疑似停滞。内核计数无法证明远程下载或模型推理的具体状态。沉默和一次停滞告警均不单独触发强杀。

Codex 使用 workspace-write 并关闭交互式自动授权，启用内置网页检索。订阅身份和预装 CLI 来自专用账号。权限不足通过最终 schema 的 needs_permission、原因、动作和对象报告；本轮退出，台账停在 waiting_confirmation。没有原地提权或授权协议。获得单独授权后需另行创建范围清楚的新任务，并收尾原任务。

终态取决于退出码、turn.completed、结构化简报和交付文件检查。产物必须是本任务目录内非空普通文件，不接受软链或越界路径。Markdown 产物每任务最多两篇，每篇最多 64 KiB。监管器将已清洗的正文和最多 200 字摘要交付给核心；核心将正文存入租户的 chat_documents，任务事件仅携带卡片摘要。其他文件类型沿用原有路径回执。事件日志保留时间、类型和命令生命周期，省略原始命令输出、凭据和推理文本。报告内容与业务结论由子代理提供；文件存在性检查不等同于内容正确性验证。

## 远端组件

| 组件 | 位置及职责 |
|---|---|
| `famila-codex-test.service` | 管理固定任务模板与快照。仅通过私有 Unix socket 接单，无公网端口。服务和回执文件由 root 管理 |
| `/opt/famila-codex-test` | 安装 supervisor.py 和 result.schema.json。CLI 使用 /opt/famila-codex/0.174.0/npm 下完整官方 Linux x64 包，包含命令执行宿主和资源 |
| `/srv/famila-codex-test/work/<任务ID>/` | famila-codex 的任务工作目录。每个任务有独立 systemd cgroup、工作目录和 PID 命名空间 |
| `/var/lib/famila-supervisor` | 私有收件记录 codex-receipts.sqlite、每任务生命周期 JSONL、snapshots/<任务ID>。SQLite 仅保存执行端收据，业务台账及集成验证始终使用远端 PostgreSQL |
| `/usr/local/sbin/famila-codex-test-work` | 每次执行前保存完整工作区快照。恢复需通过可信管理员调用 restore TASK SNAPSHOT，执行期间拒绝恢复 |

停止和超时处理整个任务 cgroup。监管服务重启会停止依赖它的执行单元，将中断记为失败。单独重启本机适配器时，远端仍可工作，本机重新连接后收取漏掉的回执。

## Windows 直连测试执行器

HTTPS 网关独立运行，监听 TCP 18443。它校验客户端证书，仅将 GET /health 与 POST /sync 送往原有私有 socket。客户端验证服务器证书及 IP。腾讯云入站规则可限定为开发机公网出口 IP/32。正式聊天使用原有配置。

1. 在仓库根目录用 PowerShell 执行 `./ops/codex-test/new-client.ps1`。已有证书的机器可直接复用。客户端私钥和签发私钥均保存在被 Git 忽略的 `.famila/codex-https/`。只将该目录中的 `client-ca.crt` 与 `ops/codex-test/{https-gateway.py,install-https.sh,famila-codex-https.service}` 放在服务器同一目录中。
2. 在服务器该目录执行 `sudo bash install-https.sh client-ca.crt 43.165.187.223`。脚本先检查私有监管器健康状况，再生成服务端证书并启动独立网关。经可信控制台或 SSH 将服务器上的公开证书 `/etc/famila-codex-https/server.crt` 复制到本机 `.famila/codex-https/server.crt`。
3. 在本机 `.env` 中按 `.env.example` 填入 `FAMILA_CODEX_TEST_URL` 和三个证书文件路径。使用 HTTPS 时移除 `FAMILA_CODEX_TEST_SOCKET`。在仓库根目录设置 `$env:FAMILA_DB_ENV='test'`，构建后执行 `node scripts/codex-agent-live.cjs --health-only`，此检查仅调用健康接口。测试库配置确认后再执行 `node scripts/codex-agent-live.cjs --cancel-only`。
4. 停用公网入口可执行 `sudo systemctl disable --now famila-codex-https.service` 并撤销云安全组规则。客户端和服务端证书有效期为一年。

## 私有 socket 测试端配置

本机 `FAMILA_CODEX_TEST_SOCKET` 为本地 Unix socket 的绝对路径；未配置时关闭此功能。启动测试运行时进程前设置 `FAMILA_DB_ENV=test`、`FAMILA_HDSI_MODE=native`、`FAMILA_HDSI_ACTIONS=1`。数据库走已有独立 SSH 转发。每个测试库只能有一个运行时所有者。

如需重建执行器连接，可在已持有原主机密钥和部署身份的 Mac 上运行以下命令并保持该终端打开。使用本机私有目录，仅在确认旧转发已退出后处理残余 socket 文件。

```bash
ssh -NT -o ExitOnForwardFailure=yes -o StreamLocalBindMask=0177 \
  -o StrictHostKeyChecking=yes -o HostKeyAlias=43.165.135.11 \
  -o IdentitiesOnly=yes -i ~/Downloads/famila.pem \
  -L "$PWD/.famila/codex-test.sock:/run/famila-codex-test/control.sock" \
  ubuntu@43.165.187.223
```

可通过 `curl --unix-socket "$PWD/.famila/codex-test.sock" http://localhost/health` 读取测试监管服务状态。远端阈值在 /etc/famila-codex-test.conf 配置，见 .env.example。参数仅在测试监管服务启动时读取；有任务运行期间重启它将中止任务。
