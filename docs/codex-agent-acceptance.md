# Famila 后台 Codex 测试环境验收

2026-12-04，上海时间。本地 native HDSI 使用测试配置与东京 PostgreSQL `famila_test`，通过私有 SSH 转发访问东京测试监管器。用户输入经事件池交给法弥拉，测试程序不直接调用派单或取消工具。执行器使用真实 Codex。验收范围为后端事件和 outbox，未做手机或 QQ 投递测试。

| 检查 | 结果和证据 |
|---|---|
| 构建及边界 | TypeScript 构建通过，边界检查通过（266 个 TS 文件），`vendor/hdsi` 无工作区差异。 |
| 离线回归 | Node 20.19.5 运行现有套件 133/133；另运行 tests 下 CJS 套件 30/30，含停止证据与编号冲突回归。 |
| 监管器 | Python 离线用例 9/9，11.94 秒。覆盖并发上限、超时、停止进程、标准输出提前关闭、安静的推理、模拟下载活动、停滞后恢复、权限和摘要边界、重启后回执重放。模拟 CPU/I/O 活动只验证判断逻辑。 |
| 快照恢复 | 东京测试任务 phase3-5f67e60c-05a7-4912-9ddd-06d1b16399f2 使用快照 20261204T100140766682652 恢复；原文件内容复原，快照之后新增的文件消失。 |
| 场景 A，调研中继续聊天 | 请求至“收到”26.48 秒；闲聊响应 38.20 秒，回复时调研仍在运行。请求至完成约 200 秒，含指定的 150 秒等待；终态至法弥拉汇报约 25 秒。台账 completed、产物及自然语言交付均已核对。报告 1942 字节，包含两条 MDN 来源链接。 |
| 场景 B 首轮 | 失败。法弥拉回复“停了”，没有持久停止请求。计时脚本运行满 180 秒并写出 finished.txt。保留了失败记录。 |
| 场景 B 修复后 | 通过。新任务开始后收到自然语言喊停，台账登记 1 条停止请求，终态 cancelled（修订 4），从用户喊停到观察到终态为 52.02 秒。真实任务目录中有 started.txt；在其创建 190 秒时没有 finished.txt，执行单元 inactive、MainPID=0。停止消息和后续相关回执的 outbox 均为零条，用户未收到停止确认或迟到的完成通知。 |
| 收尾 | 真实 HDSI 实例及本轮数据库客户端已关闭；保留验收前已有测试隧道。测试监管服务 active=0 个任务。线上 core、qq、mobile 服务保持 active，PID 分别为 80259、80260、77309，与验收前一致。 |

## 证据

两个请求均使用独立 UUID。以下原始证据保存在验收机器的本地目录，Git 默认忽略该目录；其他机器可用下方命令生成新的证据。

- 主流程和首轮喊停：[时间线](../evals/companion_zh/reports/codex-agent-20032244-cdc9-4687-ac5e-57cad1ab080e/timeline.json)、[执行端交付的报告副本](../evals/companion_zh/reports/codex-agent-20032244-cdc9-4687-ac5e-57cad1ab080e/report.md)。时间线总状态 failed 对应随后执行的首轮喊停。
- 喊停复测：[时间线](../evals/companion_zh/reports/codex-agent-d74cfdc7-c8b0-4cf4-87b9-e8000a4490f5/timeline.json)、[测试库修订和收件记录](../evals/companion_zh/reports/codex-agent-d74cfdc7-c8b0-4cf4-87b9-e8000a4490f5/ledger.json)。
- 东京测试监管脚本 SHA-256 与本地一致，为 `e33c0772ca23421758f05fd191b2f8ea6ca017a582c4dce7a64007ca43c3e055`。部署时仅重启空闲的 famila-codex-test.service。

## 复测与日常使用

按 [测试执行器运维说明](../ops/codex-test/README.md) 准备测试库和私有监管 socket。确认测试库没有其他 HDSI 实例后，在仓库根目录执行以下命令。受理、心跳、权限请求、结束均由法弥拉消费，用户可在聊天中表达喊停意图。可通过时间线对应的任务 ID 查台账、执行端任务目录与快照。

```sh
npm run build
npm run check:boundaries
npm test
node --test tests/*.test.cjs
python3 -B tests/codex-supervisor-fixture.py
FAMILA_DB_ENV=test FAMILA_CODEX_TEST_SOCKET="$PWD/.famila/codex-test.sock" node scripts/codex-agent-live.cjs
```

单独复测喊停可给最后一条命令追加 `--cancel-only`。实时测试会消耗模型额度、创建新任务并保留记录。离线 Node 测试须使用与已安装原生模块 ABI 匹配的 Node 版本。监管器收到指令后的单独强杀耗时未独立采样，52.02 秒包含主脑排队、决策、工具调用和台账回流。本轮检验了指定场景；中文回复校验只覆盖已知表达，终态判断应以台账为准。
