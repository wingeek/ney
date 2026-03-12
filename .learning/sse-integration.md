# SSE 集成到飞书服务

## 概述

将 IronClaw 的 SSE (Server-Sent Events) 接口集成到飞书回调服务中，实现实时响应收集后统一回复飞书。

## 架构

```
飞书消息 → 飞书服务 → HTTP POST /api/chat/send → SSE /api/chat/events → 收集完整响应 → 飞书回复
```

## 核心文件

- `sse-client.ts` - SSE 客户端模块
- `index.ts` - 飞书服务主文件

## 关键实现

### 1. SSE 流处理

使用 `fetch` + `ReadableStream` 处理 SSE，而不是 `EventSource`：

```typescript
const response = await fetch(sseUrl, {
  headers: { Accept: "text/event-stream" }
});

const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffer = "";

// 读取流
const { done, value } = await reader.read();
buffer += decoder.decode(value, { stream: true });

// 解析 SSE 格式
// event: eventType
// data: jsonData
```

### 2. SSE 事件格式解析

SSE 标准格式：
```
event: response
data: {"content": "Hello", "thread_id": "xxx"}

event: tool_started
data: {"name": "search", "thread_id": "xxx"}
```

解析逻辑：
```typescript
let currentEventType = "message";
let currentData = "";

for (const line of lines) {
  if (line.startsWith("event:")) {
    currentEventType = line.slice(6).trim();
  } else if (line.startsWith("data:")) {
    currentData += line.slice(5).trim();
  } else if (line === "") {
    // 空行表示事件结束
    await processEvent(currentEventType, currentData);
    currentEventType = "message";
    currentData = "";
  }
}
```

### 3. 响应收集策略

- `response` 事件包含最终完整响应
- 收集所有 `response` 内容片段
- 流结束或收到 `response` 事件时返回

### 4. 自动审批

```typescript
if (this.autoApprove && eventType === "approval_needed") {
  await this.approveTool(request_id, "always", thread_id);
}
```

## 事件类型

| 事件 | 说明 | 处理 |
|------|------|------|
| `response` | 响应内容 | 收集并返回 |
| `thinking` | 思考过程 | 日志输出 |
| `tool_started` | 工具启动 | 日志输出 |
| `tool_completed` | 工具完成 | 日志输出 |
| `tool_result` | 工具结果 | 日志输出 |
| `approval_needed` | 需要审批 | 自动审批（可配置） |
| `auth_required` | 需要认证 | 日志输出 |
| `error` | 错误 | 记录错误 |
| `heartbeat` | 心跳 | 忽略 |

## 环境变量

```bash
# API 类型选择
CHAT_API_TYPE=sse  # 或 chatCompletions

# SSE 配置
SSE_TIMEOUT=120000      # 超时时间（毫秒）
SSE_AUTO_APPROVE=true   # 自动审批工具调用
```

## 注意事项

1. **超时处理**：SSE 连接可能长时间不结束，必须设置超时
2. **流式读取**：使用 `decoder.decode(value, { stream: true })` 处理跨 chunk 的数据
3. **缓冲区管理**：保留不完整的行到下次处理
4. **TypeScript 类型**：`cachedAccessToken` 为 `string | null`，返回时需要 `as string` 断言

## 错误处理

```typescript
try {
  const response = await sendSSEMessage(...);
  return response;
} catch (error) {
  console.error("[SSE] 请求失败:", error);
  return null;
}
```

## 与飞书集成

飞书消息处理是异步的（`forwardToAgent(event)` 不 await），避免阻塞回调响应。

```typescript
// 飞书要求快速响应，所以异步处理
forwardToAgent(event);  // 不等待
return new Response(JSON.stringify({ code: 0, msg: "success" }));
```
