# Bun 环境 SSE 处理模式

## 为什么不用 EventSource

在 Bun/Node.js 服务端环境中，`EventSource` 是浏览器 API，不适合用于：
- 服务端发起的 SSE 连接
- 需要自定义 Header（如 Authorization）的场景

## 推荐方案：fetch + ReadableStream

```typescript
const response = await fetch(sseUrl, {
  headers: {
    Accept: "text/event-stream",
    Authorization: `Bearer ${token}`,
  },
});

const reader = response.body!.getReader();
const decoder = new TextDecoder();
let buffer = "";

while (true) {
  const { done, value } = await reader.read();
  if (done) break;

  buffer += decoder.decode(value, { stream: true });

  // 处理完整的行
  const lines = buffer.split("\n");
  buffer = lines.pop() || ""; // 保留不完整的行

  for (const line of lines) {
    // 解析 SSE 格式...
  }
}
```

## 关键点

1. **`{ stream: true }`**：告诉 decoder 可能还有更多数据，正确处理跨 chunk 的多字节字符

2. **缓冲不完整行**：最后一个元素可能是不完整的，需要保留到下次处理

3. **空行分隔事件**：SSE 规范中空行表示一个事件的结束

## Bun 特定优化

```typescript
// Bun 内置 fetch，无需额外库
// Bun 的 ReadableStream 实现是原生的，性能好

// 如果需要 EventSource（浏览器端或特定场景）
// Bun 支持 but 不推荐用于服务端 SSE 客户端
```

## 超时控制

```typescript
const timeoutId = setTimeout(() => {
  reader.cancel();
  reject(new Error("SSE timeout"));
}, timeout);

// 完成时清理
clearTimeout(timeoutId);
```

## 与 Hono 框架集成

如果服务端需要提供 SSE（而不是消费）：

```typescript
import { streamSSE } from "hono/streaming";

app.get("/events", (c) => {
  return streamSSE(c, async (stream) => {
    await stream.writeSSE({ event: "ping", data: "hello" });
  });
});
```
