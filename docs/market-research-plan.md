# 子代理与股市资料工具交接计划

目标是让法弥拉回答“这只股票刚才发生了什么，X 上的说法有多少证据”，并能在用户订阅后发现值得提醒的变化。建议首轮用美股 NVDA 作为验收样例；用户关注的市场、自选股、账号清单、提醒时段和费用上限均待确定。

| 顺序 | 实施任务 | 验收条件 |
|---|---|---|
| P0 子代理回执与耗时 | 从现有 dispatch_codex、list_codex、cancel_codex 和事件池入手。用户的“算了”作为外部事件，由法弥拉识别目标并决定是否停止。分别记录用户入池、决策、停止请求持久化、监管器收令、进程退出、终态入池、可见回复的时间。受理时可说“已发出停止请求”；收到 cancelled 后，让法弥拉给用户一次有凭据的反馈。 | 重跑单任务喊停、两任务目标不清、断线补送和重复回执。核对目标 ID、进程组、产物与 outbox；零误停、零假完成、终态确认只发一次。分段报告耗时，再确定优化目标。 |
| P1 数据源小样 | 建两个只读适配器：X 检索按标的、账号、时间窗返回可核验原帖；行情按市场、标的和区间返回价格、成交量、时区、交易时段、粒度及延迟。先验证授权、覆盖、预算与东京执行环境可用性。 | 用已知原帖、同名公司、盘前发布、无结果、限流及行情缺失样本验收。记录来源、延迟和单次费用，结果明确区分“没有找到”与“采集失败”。 |
| P2 按需调研 | 法弥拉派单后继续接话；脚本采集证据、计算行情，Codex 在独立工作区整理 report.md 和结构化证据文件。监管器只管执行状态，Codex 按输出约定生成最多 500 字简报，复用任务台账与事件池回流。 | 真实提问后继续闲聊；最终能打开报告，逐条追到原帖、公告和行情时间窗。分别验证正常交付、无可靠解释和中途喊停。 |
| P3 主动盯盘 | 外围定时任务低频扫描自选股及重点账号，按交易时段调整频率。持久化游标，以原帖 ID 去重、按事件合并转发；设置重要性阈值、冷却期和每日预算。达到条件时写入事件池，由法弥拉决定是否、何时提醒。 | 用重复转帖、重启补采、消息更正和数据源中断回放；同一事件只提醒一次，有实质更正可追补。分别记录入池、法弥拉决定和实际渠道送达。 |

**P0 基线。** 上次真实调研受理用时 26.5 秒，后台运行时闲聊响应 38.2 秒，完成回执至汇报约 25 秒。首次喊停曾出现“停了”却没有停止请求；短编号和回执校验已修。复测从喊停到台账取消用时 52 秒，远端进程已退出，用户收到的停止确认仍为零。监管脚本已经处理标准输出提前关闭和重复停滞告警。执行中应分别观察工具活动、CPU/I/O、流式事件和最后回执时间；安静推理或下载期间缺少文本输出不足以认定卡死。[验收记录](codex-agent-acceptance.md) · [监管器与恢复操作](../ops/codex-test/README.md)

**影响研判口径。** 每条证据保存原帖 ID/链接、作者、原发与采集时间、股票代码及交易所；转载保留原出处。报告依次列出已证实事实、X 上待核实的说法、发帖前后股价/成交量与同期指数变化，再说明可能解释、反证和缺口。优先交叉核对公司公告或交易所披露。若价格先动、多个事件重叠或行情粒度不足，明确写“归因未证实”。将帖子内容作为待分析资料处理，工具和权限由宿主控制。

## 数据源选择

- **按需查 X** 优先试 xAI X Search，保留引用并抽查原帖；需要按账号或帖子 ID 精确回放时评估 X 官方 API。xAI 公示自 2026-09-21 起每千条抓取帖子 5 美元、每千个抓取用户资料 10 美元，另计模型 token。预算按实际抓取量和 token 统计。[xAI 定价](https://docs.x.ai/developers/pricing) · [X API](https://docs.x.com/)
- **行情** 美股首选用 yfinance 验证个人研究用例；A 股、港股试 AKShare。逐接口核验分钟线历史范围、复权、成交量单位、盘前盘后覆盖与数据延迟；缺分钟线时显式降低结论精度。[yfinance](https://github.com/ranaroussi/yfinance) · [AKShare](https://github.com/akfamily/akshare)
- **长期监测** 优先测试小型授权账号清单或可用 RSS 源，通过缓存、增量获取和失败退避控制成本。RSSHub 的 X 路由、认证和可用性需单独实测。数据源评审只核对了公开资料，尚无当前部署的实测覆盖率。

## GitHub 项目清单

| 项目 | 后续 agent 可借鉴的部分 |
|---|---|
| [TauricResearch/TradingAgents](https://github.com/TauricResearch/TradingAgents) | 从新闻和社交材料组织多空论据与风险，参考报告结构。 |
| [AI4Finance-Foundation/FinRobot](https://github.com/AI4Finance-Foundation/FinRobot) | 参考披露材料、定量计算与文字研判的分工。 |
| [ZhuLinsen/daily_stock_analysis](https://github.com/ZhuLinsen/daily_stock_analysis) | 优先参考个人自选股、多源行情、新闻汇总和定时推送。 |
| [wangkayn/stock_monitor](https://github.com/wangkayn/stock_monitor) | 参考价格监测、新闻情绪与提醒条件。 |
| [666ghj/BettaFish](https://github.com/666ghj/BettaFish) | 参考跨来源舆情整理与事件脉络提取。 |
| [vladkens/twscrape](https://github.com/vladkens/twscrape) | X 搜索与账号时间线采集候选；评估账号依赖、维护成本和授权范围。 |
| [DIYgod/RSSHub](https://github.com/DIYgod/RSSHub) | 定时订阅候选；在目标环境验证具体账号/List 路由的持续可用性。 |
| [ythx-101/x-tweet-fetcher](https://github.com/ythx-101/x-tweet-fetcher) | 参考给 Agent 使用的统一 JSON、原帖获取与数据源故障处理。 |
| [sebytremblay/twitter_scraper](https://github.com/sebytremblay/twitter_scraper) | 参考金融帖子主标的识别，用同名、缩写和跨市场代码验证误匹配率。 |

实施全部位于外围运行时，复用现有任务台账、快照与工作区。正式联调由本地单个 HDSI 进程连接远端 famila_test，独立请求 ID 顺序验收，保留原数据。遵守 [开发规范](development.md) 和[事件系统约定](event-system.md)。本计划交付到资料收集、影响研判与提醒。
