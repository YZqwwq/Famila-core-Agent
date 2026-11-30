# HDSI 批量事件池

用户消息、工具返回和子代理返回经一层适配进入同一事件池。事件池保留来源、原始数据、发生时间和关联编号；HDSI 接收整组观测，将外部信息转写为世界剧本，续写角色的感知、选择与行动。

## 调度

首个待处理事件到达后，按接收时间开启固定收集窗口，默认 200 毫秒。窗口内到达的事件组成一组，窗口不会随新事件延长。HDSI 每次处理一组；期间新事件留在池中，当前场景完成后再取下一组。事件的 `occurredAt` 保留实际发生时间，分组依据宿主接收时间。

一组内可以同时包含多条用户消息、工具返回与子代理返回。下一组事件在轮到自己前只存于事件池，不写入 HDSI 当前上下文。工具与子代理返回作为原始外部观测进入 HDSI，用户消息保留原生用户记录。HDSI 自己编写场景，也可以选择沉默；是否完成以原生场景提交为准。

`FAMILA_EVENT_BATCH_WINDOW_MS` 配置收集窗口，范围 0–5000 毫秒。每次受理最多 64 条，池中最多保留 64 条尚未完成的事件；单条 payload 最多 64000 字符，一组 payload 最多 128000 字符，超过组大小时依次处理。

## 查看当前批次进度

读取 `GET /health` 的 `eventPool.activeBatchId` 和 `eventPool.progress`。宿主领取批次后返回 `stage`、`stageStartedAt` 和 `lastProgressAt`，两个时间字段均为宿主记录的 Unix 毫秒。批次结束后进度清为空值。进度只保存在当前进程内，重启后从本次重新领取开始计时。

通常依次可看到派发（`dispatching`）、worker 准备（`preparing`）、主叙事模型调用（`model_wait`）、模型返回后的处理（`processing`）、检查场景提交（`checking_commit`）和宿主收尾（`settling`）。短阶段可能在两次查询之间完成。开启情景行动时，网关还报告 `scene_received`、`model_request`、`model_headers`、`model_body_complete`、`action_start`、`action_end` 和 `scene_complete`，多轮行动可重复出现这些阶段。

native 默认等待完整模型响应。直连时 `model_wait` 表示主叙事调用尚未返回，无法据此判断服务商是否已生成部分内容。网关的 `model_headers` 表示已收到 HTTP 响应头。worker 心跳不刷新进展时间。调度和恢复仍依据原有批次回执及持久化提交记录。

## 接入

native 模式提供 `POST /events`。事件入库后返回 202，场景处理异步完成；`GET /events` 查看事件及组状态，`GET /deliveries` 接收实际回复。回复携带 `batchId` 和 `eventIds`。例如：

```json
{
  "events": [
    { "id": "message-1", "type": "user_message", "source": "YZ", "payload": { "text": "看看返回的结果。" } },
    { "id": "search-1-result", "type": "tool_result", "source": "search", "correlationId": "message-1", "payload": { "items": [{ "title": "展览信息" }] } },
    { "id": "research-1-result", "type": "agent_result", "source": "research", "correlationId": "message-1", "payload": { "findings": ["场馆靠近地铁"] } }
  ]
}
```

多次请求也可以在同一窗口内合组。程序化 `publishEvents(events)` 等待持久受理；`sendEvent` / `sendEvents` 等待场景完成。原有 `POST /messages` 和 `sendMessage` 转换为用户事件，保持聊天客户端兼容。现有同步快捷工具仍在当前幕内完成；异步执行器把返回值发布为新事件。

## 持久化与恢复

PostgreSQL `inbox` 存原始事件，`event_batches` 存封闭组及成员，`outbox` 存回复及组编号。受理是事务操作，同一 ID、相同内容去重，改变内容则拒绝。运行中故障不会让后来事件混入已封闭组。

重启时先处理原有运行组：尚未提交场景时重用原组，原始事件记录去重；原生场景已完整收尾时补确认；存在未完成的原生提交时将组记为失败，保留记录。失败组结束后继续处理下一组。

外围只负责事件受理、分组、收发和持久化。HDSI 保留自身的叙事、记忆、情绪与意图系统。内核接入增加可选的整组观测字段和提交标记；宿主导出原生投递上下文，让即时与延后回复保持关联。

## 验收

`npm run test:events` 在本机启动原生 HDSI 和确定性模型夹具，连接远端 `famila_test`，验证跨请求混合分组、串行处理、主动沉默、去重、崩溃恢复、提交确认恢复及原始事件只记一次。跨请求验收配置 1000 毫秒窗口，容纳远端事务耗时；离线单元回归验证默认 200 毫秒的截止边界。每次生成独立报告，保留远端数据。
