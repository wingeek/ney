/**
 * IronClaw SSE Client for Feishu Integration
 *
 * 用于连接 IronClaw 的 SSE 端点，获取实时响应
 */

// ==================== 类型定义 ====================

export interface SendMessageRequest {
  content: string;
  thread_id?: string;
  timezone?: string;
}

export interface SendMessageResponse {
  message_id: string;
  status: string;
}

export interface SseEvent {
  type: string;
  [key: string]: unknown;
}

export interface ResponseEvent {
  content: string;
  thread_id?: string;
}

export interface ThinkingEvent {
  message: string;
  thread_id?: string;
}

export interface ToolStartedEvent {
  name: string;
  thread_id?: string;
}

export interface ToolCompletedEvent {
  name: string;
  success: boolean;
  error?: string;
  parameters?: string;
  thread_id?: string;
}

export interface ToolResultEvent {
  name: string;
  preview: string;
  thread_id?: string;
}

export interface ApprovalNeededEvent {
  request_id: string;
  tool_name: string;
  description: string;
  parameters: string;
  thread_id?: string;
}

export interface AuthRequiredEvent {
  extension_name: string;
  instructions?: string;
  auth_url?: string;
  setup_url?: string;
}

export interface ErrorEvent {
  message: string;
  thread_id?: string;
}

export interface ChatCallbacks {
  onResponse?: (content: string) => void;
  onThinking?: (message: string) => void;
  onToolStarted?: (name: string) => void;
  onToolCompleted?: (info: ToolCompletedEvent) => void;
  onToolResult?: (name: string, preview: string) => void;
  onApprovalNeeded?: (info: ApprovalNeededEvent) => void;
  onError?: (message: string) => void;
}

// ==================== SSE 客户端 ====================

export class IronClawSSEClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private callbacks: ChatCallbacks;
  private autoApprove: boolean;

  constructor(
    baseUrl: string,
    token: string,
    callbacks: ChatCallbacks = {},
    autoApprove: boolean = true
  ) {
    this.baseUrl = baseUrl;
    this.token = token;
    this.callbacks = callbacks;
    this.autoApprove = autoApprove;
  }

  /**
   * 发送消息并等待完整响应
   * 使用 SSE 接收实时事件，收集完整响应后返回
   */
  async sendMessage(
    content: string,
    options: {
      threadId?: string;
      timezone?: string;
      timeout?: number;
    } = {}
  ): Promise<string> {
    const timeout = options.timeout || 120000; // 默认 2 分钟超时
    const responseBuffer: string[] = [];
    const toolCalls: { name: string; status: string }[] = [];
    const errors: string[] = [];

    // 发送 HTTP 请求
    const response = await fetch(`${this.baseUrl}/api/chat/send`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        content,
        thread_id: options.threadId,
        timezone: options.timezone,
      } as SendMessageRequest),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP ${response.status}: ${errorText}`);
    }

    const result = (await response.json()) as SendMessageResponse;
    console.log(`[SSE] 消息已发送: ${result.message_id}`);

    // 连接 SSE 端点
    const sseUrl = new URL(`${this.baseUrl}/api/chat/events`);
    sseUrl.searchParams.set("token", this.token);

    console.log(`[SSE] 连接: ${sseUrl.toString()}`);

    // 使用 fetch 处理 SSE 流
    const sseResponse = await fetch(sseUrl.toString(), {
      headers: {
        Accept: "text/event-stream",
        Authorization: `Bearer ${this.token}`,
      },
    });

    if (!sseResponse.ok) {
      throw new Error(`SSE 连接失败: ${sseResponse.status}`);
    }

    if (!sseResponse.body) {
      throw new Error("SSE 响应体为空");
    }

    // 处理 SSE 流
    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => {
        reject(new Error("SSE 请求超时"));
      }, timeout);

      const reader = sseResponse.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const processEvent = async (eventType: string, data: string) => {
        if (!data) return;

        let parsed: any;
        try {
          parsed = JSON.parse(data);
        } catch {
          console.warn(`[SSE] 无法解析事件数据: ${data}`);
          return;
        }

        switch (eventType) {
          case "response": {
            const event = parsed as ResponseEvent;
            const content = event.content || "";
            responseBuffer.push(content);
            this.callbacks.onResponse?.(content);
            // response 事件表示响应完成
            clearTimeout(timeoutId);
            resolve(responseBuffer.join(""));
            break;
          }

          case "thinking": {
            const event = parsed as ThinkingEvent;
            console.log(`[SSE] 思考: ${event.message}`);
            this.callbacks.onThinking?.(event.message || "");
            break;
          }

          case "tool_started": {
            const event = parsed as ToolStartedEvent;
            const name = event.name || "";
            console.log(`[SSE] 工具启动: ${name}`);
            toolCalls.push({ name, status: "started" });
            this.callbacks.onToolStarted?.(name);
            break;
          }

          case "tool_completed": {
            const event = parsed as ToolCompletedEvent;
            const { name, success, error, parameters } = event;
            const toolCall = toolCalls.find((tc) => tc.name === name);
            if (toolCall) {
              toolCall.status = success ? "completed" : "failed";
            }
            const status = success ? "✅" : "❌";
            console.log(`[SSE] 工具完成: ${name} ${status}`);
            if (parameters) console.log(`[SSE]   参数: ${parameters}`);
            if (error) console.log(`[SSE]   错误: ${error}`);
            this.callbacks.onToolCompleted?.(event);
            break;
          }

          case "tool_result": {
            const event = parsed as ToolResultEvent;
            const { name, preview } = event;
            const toolCall = toolCalls.find((tc) => tc.name === name);
            if (toolCall) {
              toolCall.status = "result";
            }
            console.log(`[SSE] 工具结果: ${name}`);
            console.log(`[SSE]   ${preview.slice(0, 100)}${preview.length > 100 ? "..." : ""}`);
            this.callbacks.onToolResult?.(name, preview);
            break;
          }

          case "approval_needed": {
            const event = parsed as ApprovalNeededEvent;
            const { request_id, tool_name, description, parameters } = event;
            console.log(`[SSE] 需要审批: ${tool_name}`);
            console.log(`[SSE]   描述: ${description}`);
            console.log(`[SSE]   参数: ${parameters}`);
            this.callbacks.onApprovalNeeded?.(event);

            // 自动审批
            if (this.autoApprove) {
              try {
                await this.approveTool(request_id, "always", event.thread_id);
                console.log(`[SSE] 自动批准: ${request_id}`);
              } catch (err) {
                console.error(`[SSE] 审批失败:`, err);
              }
            }
            break;
          }

          case "auth_required": {
            const event = parsed as AuthRequiredEvent;
            console.log(`[SSE] 需要认证: ${event.extension_name}`);
            console.log(`[SSE]   说明: ${event.instructions || "无"}`);
            break;
          }

          case "error": {
            const event = parsed as ErrorEvent;
            const message = event.message || "未知错误";
            errors.push(message);
            console.error(`[SSE] 错误: ${message}`);
            this.callbacks.onError?.(message);
            break;
          }

          case "heartbeat":
            // 心跳，忽略
            break;

          default:
            console.log(`[SSE] 未知事件: ${eventType}`, data.slice(0, 100));
        }
      };

      const readChunk = async (): Promise<void> => {
        try {
          const { done, value } = await reader.read();

          if (done) {
            clearTimeout(timeoutId);
            // 流结束，返回已收集的响应
            if (responseBuffer.length > 0) {
              resolve(responseBuffer.join(""));
            } else if (errors.length > 0) {
              reject(new Error(errors.join("; ")));
            } else {
              resolve("");
            }
            return;
          }

          buffer += decoder.decode(value, { stream: true });

          // 解析 SSE 事件
          const lines = buffer.split("\n");
          buffer = lines.pop() || ""; // 保留不完整的行

          let currentEventType = "message";
          let currentData = "";

          for (const line of lines) {
            if (line.startsWith("event:")) {
              currentEventType = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              currentData += line.slice(5).trim();
            } else if (line === "") {
              // 空行表示事件结束
              if (currentData) {
                await processEvent(currentEventType, currentData);
              }
              currentEventType = "message";
              currentData = "";
            }
          }

          // 继续读取
          await readChunk();
        } catch (err) {
          clearTimeout(timeoutId);
          reject(err);
        }
      };

      readChunk();
    });
  }

  /**
   * 提交工具审批
   */
  async approveTool(
    requestId: string,
    action: "approve" | "always" | "deny",
    threadId?: string
  ): Promise<void> {
    const response = await fetch(`${this.baseUrl}/api/chat/approval`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        request_id: requestId,
        action,
        thread_id: threadId,
      }),
    });

    if (!response.ok) {
      throw new Error(`审批失败: ${response.statusText}`);
    }

    console.log(`[SSE] 已审批: ${action} ${requestId}`);
  }
}

// ==================== 便捷函数 ====================

/**
 * 发送消息并获取完整响应（一次性调用）
 */
export async function sendSSEMessage(
  baseUrl: string,
  token: string,
  content: string,
  options?: {
    threadId?: string;
    timezone?: string;
    timeout?: number;
    autoApprove?: boolean;
    callbacks?: ChatCallbacks;
  }
): Promise<string> {
  const client = new IronClawSSEClient(
    baseUrl,
    token,
    options?.callbacks,
    options?.autoApprove ?? true
  );

  return client.sendMessage(content, {
    threadId: options?.threadId,
    timezone: options?.timezone,
    timeout: options?.timeout,
  });
}
