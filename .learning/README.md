# Feishu Integration - 经验教训

## 项目概述

飞书机器人服务，用于接收飞书群消息并转发到 IronClaw API 进行处理，然后将响应发回飞书。

---

## 关键经验教训

### 1. 飞书回调重试机制

**问题**: 飞书会对同一消息进行多次回调推送（相同的 `event_id` 和 `message_id`）。

**原因**:
- 飞书期望在短时间内（1-3秒）收到 HTTP 响应
- 如果处理时间过长，飞书认为超时并重试推送

**解决方案**:
```typescript
// ❌ 错误：等待处理完成
await forwardToAgent(event);
return response;

// ✅ 正确：异步处理，立即返回
forwardToAgent(event);  // 不等待
return new Response(JSON.stringify({ code: 0, msg: "success" }));
```

**最佳实践**:
- 收到回调后立即返回成功响应
- 将耗时操作（调用外部 API、发送消息）放到异步执行
- 可选：使用 `message_id` 去重防止重复处理

---

### 2. 避免机器人无限循环响应

**问题**: 机器人发送消息后，又收到自己的消息并再次响应，形成循环。

**解决方案**:
```typescript
// 检查发送者类型
const senderType = event.sender?.sender_type;
const senderAppId = event.sender?.sender_id?.app_id;

// 跳过机器人自己的消息
if (senderType === "app" || senderAppId === FEISHU_APP_ID) {
  console.log("跳过机器人自己发送的消息");
  return response;
}
```

**注意**: 飞书机器人发送消息时，`sender_type` 通常为 `"app"` 而不是 `"user"`。

---

### 3. 环境变量驱动的 API 选择

**设计模式**: 使用环境变量选择不同的 API 接口。

```typescript
// 配置
const CHAT_API_TYPE = (process.env.CHAT_API_TYPE || "sse") as "chatCompletions" | "sse";

// 使用
if (CHAT_API_TYPE === "sse") {
  replyContent = await sendViaSSE(userContent);
} else {
  replyContent = await sendViaChatCompletions(userContent, feishuContext);
}
```

**好处**:
- 无需修改代码即可切换接口
- 便于测试和调试
- 支持多种部署场景

---

### 4. SSE 客户端设计

**关键点**:

1. **超时控制**: 必须设置超时，避免无限等待
2. **流式解析**: 正确处理 SSE 事件的增量到达
3. **事件类型**: 处理各种事件类型（response, thinking, tool_started 等）
4. **自动审批**: 支持自动审批工具调用请求

```typescript
// SSE 事件解析示例
const lines = buffer.split("\n");
buffer = lines.pop() || ""; // 保留不完整的行

for (const line of lines) {
  if (line.startsWith("event:")) {
    currentEventType = line.slice(6).trim();
  } else if (line.startsWith("data:")) {
    currentData += line.slice(5).trim();
  } else if (line === "") {
    // 空行表示事件结束
    await processEvent(currentEventType, currentData);
  }
}
```

---

### 5. 飞书消息格式

**文本消息**:
```json
{
  "msg_type": "text",
  "content": "{\"text\":\"消息内容\"}"
}
```

**注意**: `content` 字段需要是 JSON 字符串，不是直接的文本。

---

### 6. Access Token 缓存

**问题**: 飞书 Access Token 有有效期（通常 2 小时），频繁获取会触发限流。

**解决方案**:
```typescript
let cachedAccessToken: string | null = null;
let tokenExpireTime: number = 0;

async function getFeishuAccessToken(): Promise<string> {
  // 检查缓存（提前5分钟过期）
  if (cachedAccessToken && Date.now() < tokenExpireTime - 5 * 60 * 1000) {
    return cachedAccessToken;
  }
  // ... 获取新 token
}
```

---

## 架构决策

### API 端点设计

```
/feishu/webhook/callback  - 飞书回调入口
/feishu/webhook/health    - 健康检查
```

### 配置项

| 环境变量 | 说明 | 默认值 |
|---------|------|--------|
| `PORT` | 服务端口 | 3002 |
| `IRONCLAW_API_BASE` | IronClaw API 地址 | http://localhost:3000 |
| `IRONCLAW_API_TOKEN` | API 认证令牌 | - |
| `CHAT_API_TYPE` | API 类型 (chatCompletions/sse) | sse |
| `SSE_TIMEOUT` | SSE 超时时间(ms) | 120000 |
| `SSE_AUTO_APPROVE` | 自动审批工具调用 | true |
| `FEISHU_APP_ID` | 飞书应用 ID | - |
| `FEISHU_APP_SECRET` | 飞书应用密钥 | - |

---

## 调试技巧

1. **日志标记**: 使用 emoji 前缀区分不同操作
   - `🔑` 认证相关
   - `📥` 接收消息
   - `📤` 发送请求
   - `✅` 成功
   - `❌` 失败
   - `🔧` 工具调用

2. **请求追踪**: 打印完整的请求/响应 JSON

3. **事件检查**: 检查 `event_id` 和 `message_id` 是否重复

---

## 文件结构

```
services/feishu/
├── index.ts           # 主服务入口
├── sse-client.ts      # SSE 客户端封装
├── .env.example       # 环境变量示例
├── .learning/         # 经验教训文档
│   └── README.md
├── package.json
└── tsconfig.json
```
