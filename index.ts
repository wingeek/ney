import { Hono } from "hono";
import { serve } from "bun";
import { IronClawSSEClient, sendSSEMessage } from "./sse-client";

// 配置 - 从环境变量读取
const ENCRYPT_KEY = process.env.FEISHU_ENCRYPT_KEY || "";
const VERIFICATION_TOKEN = process.env.FEISHU_VERIFICATION_TOKEN || "";
const FEISHU_APP_ID = process.env.FEISHU_APP_ID || "";
const FEISHU_APP_SECRET = process.env.FEISHU_APP_SECRET || "";
const PORT = parseInt(process.env.PORT || "3002");

// IronClaw API 配置
const IRONCLAW_API_BASE = process.env.IRONCLAW_API_BASE || "http://localhost:3000";
const IRONCLAW_API_TOKEN = process.env.IRONCLAW_API_TOKEN || "";
const CHAT_API_TYPE = (process.env.CHAT_API_TYPE || "sse") as "chatCompletions" | "sse";

// SSE 配置
const SSE_TIMEOUT = parseInt(process.env.SSE_TIMEOUT || "120000"); // 默认 2 分钟
const SSE_AUTO_APPROVE = process.env.SSE_AUTO_APPROVE !== "false"; // 默认自动审批

// API 端点
const API_ENDPOINTS = {
  chatCompletions: "/v1/chat/completions",  // OpenAI 兼容接口
  sse: "/api/chat/send",                    // SSE 接口
};

// 飞书 API 配置
const FEISHU_API_BASE = "https://open.feishu.cn/open-apis";

// Access Token 缓存
let cachedAccessToken: string | null = null;
let tokenExpireTime: number = 0;

const app = new Hono();

/**
 * 获取飞书 Access Token
 */
async function getFeishuAccessToken(): Promise<string> {
  // 检查缓存是否有效（提前5分钟过期）
  if (cachedAccessToken && Date.now() < tokenExpireTime - 5 * 60 * 1000) {
    return cachedAccessToken as string;
  }

  if (!FEISHU_APP_ID || !FEISHU_APP_SECRET) {
    throw new Error("FEISHU_APP_ID or FEISHU_APP_SECRET is not configured");
  }

  const response = await fetch(`${FEISHU_API_BASE}/auth/v3/tenant_access_token/internal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: FEISHU_APP_ID,
      app_secret: FEISHU_APP_SECRET,
    }),
  });

  const data = await response.json() as any;

  if (data.code !== 0) {
    throw new Error(`Failed to get access token: ${data.msg}`);
  }

  cachedAccessToken = data.tenant_access_token;
  tokenExpireTime = Date.now() + (data.expire || 7200) * 1000;

  console.log("🔑 获取飞书 Access Token 成功");
  return cachedAccessToken as string;
}

/**
 * 发送消息到飞书
 */
async function sendFeishuMessage(receiveId: string, receiveIdType: string, content: string, msgType: string = "text"): Promise<void> {
  try {
    const accessToken = await getFeishuAccessToken();

    const body: any = {
      receive_id: receiveId,
      msg_type: msgType,
      content: msgType === "text" ? JSON.stringify({ text: content }) : content,
    };

    const response = await fetch(
      `${FEISHU_API_BASE}/im/v1/messages?receive_id_type=${receiveIdType}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${accessToken}`,
        },
        body: JSON.stringify(body),
      }
    );

    const result = await response.json() as any;

    if (result.code === 0) {
      console.log("📨 消息已发送到飞书");
    } else {
      console.error("❌ 发送飞书消息失败:", result);
    }
  } catch (error) {
    console.error("❌ 发送飞书消息错误:", error);
  }
}

/**
 * 从 OpenAI 响应中提取文本内容
 */
function extractChatResponse(result: any): string {
  // OpenAI 格式: choices[0].message.content
  if (result.choices?.[0]?.message?.content) {
    return result.choices[0].message.content;
  }
  // 兼容其他格式
  if (result.content) {
    return result.content;
  }
  if (result.message) {
    return result.message;
  }
  return JSON.stringify(result);
}

/**
 * 解密飞书回调数据
 */
async function decrypt(encrypted: string): Promise<string> {
  if (!ENCRYPT_KEY) {
    throw new Error("FEISHU_ENCRYPT_KEY is not configured");
  }

  const keyBuffer = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(ENCRYPT_KEY)
  );
  const key = await crypto.subtle.importKey(
    "raw",
    keyBuffer,
    { name: "AES-CBC" },
    false,
    ["decrypt"]
  );

  const encryptedBuffer = Uint8Array.from(atob(encrypted), (c) =>
    c.charCodeAt(0)
  );

  const iv = encryptedBuffer.slice(0, 16);
  const cipherText = encryptedBuffer.slice(16);

  const decryptedBuffer = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv },
    key,
    cipherText
  );

  const decrypted = new TextDecoder().decode(decryptedBuffer);
  const padding = decrypted.charCodeAt(decrypted.length - 1);
  return decrypted.slice(0, -padding);
}

/**
 * 处理 URL 验证请求
 */
function handleUrlVerification(body: any): Response {
  const { challenge, token, type } = body;

  if (VERIFICATION_TOKEN && token !== VERIFICATION_TOKEN) {
    console.warn("Token verification failed");
    return new Response(JSON.stringify({ error: "Invalid token" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }

  console.log("URL verification successful, returning challenge:", challenge);

  return new Response(JSON.stringify({ challenge }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * 提取消息中的文本内容
 */
function extractMessageContent(event: any): string {
  const message = event?.message;
  if (!message?.content) return "";

  try {
    const content = JSON.parse(message.content);
    // 处理不同消息类型
    if (content.text) return content.text;
    if (content.content) return content.content;
    return message.content;
  } catch {
    return message.content || "";
  }
}

/**
 * 从文本中提取 URL
 */
function extractUrls(text: string): string[] {
  const urlPattern = /https?:\/\/[^\s<>"{}|\\^`\[\]]+/gi;
  const matches = text.match(urlPattern);
  return matches || [];
}

/**
 * 构建 API 请求头
 */
function buildApiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (IRONCLAW_API_TOKEN) {
    headers["Authorization"] = `Bearer ${IRONCLAW_API_TOKEN}`;
  }
  return headers;
}

/**
 * 通过 OpenAI 兼容接口发送消息
 */
async function sendViaChatCompletions(content: string, feishuContext: any): Promise<string | null> {
  const url = `${IRONCLAW_API_BASE}${API_ENDPOINTS.chatCompletions}`;

  const payload = {
    model: "default",
    messages: [{ role: "user", content }],
    feishu_context: feishuContext,
    stream: false,
  };

  console.log("📤 [ChatCompletions] 发送请求:", url);

  const response = await fetch(url, {
    method: "POST",
    headers: buildApiHeaders(),
    body: JSON.stringify(payload),
  });

  if (response.ok) {
    const result = await response.json();
    console.log("✅ [ChatCompletions] 响应成功");
    return extractChatResponse(result);
  } else {
    console.error("❌ [ChatCompletions] 请求失败:", response.status, await response.text());
    return null;
  }
}

/**
 * 通过 SSE 接口发送消息并获取完整响应
 */
async function sendViaSSE(content: string, threadId: string | null = null): Promise<string | null> {
  console.log("📤 [SSE] 发送请求:", IRONCLAW_API_BASE);

  try {
    const response = await sendSSEMessage(
      IRONCLAW_API_BASE,
      IRONCLAW_API_TOKEN,
      content,
      {
        threadId: threadId || undefined,
        timeout: SSE_TIMEOUT,
        autoApprove: SSE_AUTO_APPROVE,
        callbacks: {
          onThinking: (message) => console.log(`💭 [SSE] 思考: ${message}`),
          onToolStarted: (name) => console.log(`🔧 [SSE] 工具启动: ${name}`),
          onToolCompleted: (info) => {
            const status = info.success ? "✅" : "❌";
            console.log(`🔧 [SSE] 工具完成: ${info.name} ${status}`);
          },
          onError: (message) => console.error(`❌ [SSE] 错误: ${message}`),
        },
      }
    );

    console.log("✅ [SSE] 响应完成");
    return response;
  } catch (error) {
    console.error("❌ [SSE] 请求失败:", error);
    return null;
  }
}

/**
 * 转发消息到 IronClaw API
 */
async function forwardToAgent(event: any): Promise<void> {
  try {
    const messageContent = extractMessageContent(event);
    const urls = extractUrls(messageContent);

    // 构建用户消息内容，包含原始消息和提取的链接
    let userContent = messageContent;
    if (urls.length > 0) {
      userContent += `\n\n引用链接:\n${urls.map(u => `- ${u}`).join('\n')}`;
    }

    const feishuContext = {
      chat_id: event.message?.chat_id,
      sender: event.sender,
      message_type: event.message?.message_type,
      message_id: event.message?.message_id,
      urls: urls,
    };

    // 根据环境变量选择接口
    let replyContent: string | null = null;

    if (CHAT_API_TYPE === "sse") {
      replyContent = await sendViaSSE(userContent);
    } else {
      replyContent = await sendViaChatCompletions(userContent, feishuContext);
    }

    // 发送回复到飞书
    if (replyContent) {
      const chatId = event.message?.chat_id;
      if (chatId) {
        await sendFeishuMessage(chatId, "chat_id", replyContent);
      }
    }
  } catch (error) {
    console.error("❌ 转发错误:", error);
  }
}

/**
 * 处理回调事件
 */
async function handleCallback(body: any): Promise<Response> {
  // console.log("📥 收到回调事件:", JSON.stringify(body, null, 2));

  const { header, event } = body;

  // 检查是否是消息接收事件
  if (header?.event_type === "im.message.receive_v1" && event) {
    // 跳过机器人自己发送的消息，避免无限循环
    const senderAppId = event.sender?.sender_id?.app_id;
    const senderType = event.sender?.sender_type;

    console.log(`🔍 检查发送者: senderType=${senderType}, senderAppId=${senderAppId}, myAppId=${FEISHU_APP_ID}`);

    // 通过 app_id 或 sender_type 判断是否是机器人自己
    if (senderType === "app" || (FEISHU_APP_ID && senderAppId === FEISHU_APP_ID)) {
      console.log("⏭️ 跳过机器人自己发送的消息");
      return new Response(JSON.stringify({ code: 0, msg: "success" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    console.log("💬 收到用户消息事件，准备转发...");
    forwardToAgent(event);  // 异步执行，不等待完成
  }

  return new Response(JSON.stringify({ code: 0, msg: "success" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

// 主回调路由
app.post("/feishu/webhook/callback", async (c) => {
  try {
    const body = await c.req.json();

    // 检查是否是加密请求
    if (body.encrypt) {
      console.log("🔐 收到加密回调");
      const decryptedData = await decrypt(body.encrypt);
      const parsedBody = JSON.parse(decryptedData);
      console.log("🔓 解密后数据:", parsedBody);

      if (parsedBody.type === "url_verification") {
        return handleUrlVerification(parsedBody);
      }
      return handleCallback(parsedBody);
    }

    // 未加密的请求
    console.log("📥 收到未加密回调:", body);

    if (body.type === "url_verification") {
      return handleUrlVerification(body);
    }

    return handleCallback(body);
  } catch (error) {
    console.error("❌ 处理回调错误:", error);
    return c.json({ error: "Internal server error" }, 500);
  }
});

// 健康检查
app.get("/feishu/webhook/health", (c) => {
  return c.text("ok");
});

// 启动服务器
console.log(`🚀 Feishu callback server running on http://localhost:${PORT}`);
console.log(`📋 Callback URL: https://avatar.neychang.com/feishu/webhook/callback`);
console.log(`🔗 IronClaw API Base: ${IRONCLAW_API_BASE}`);
console.log(`📡 Chat API Type: ${CHAT_API_TYPE} (${API_ENDPOINTS[CHAT_API_TYPE]})`);
console.log(`⏱️  SSE Timeout: ${SSE_TIMEOUT}ms`);
console.log(`🔐 SSE Auto Approve: ${SSE_AUTO_APPROVE}`);
console.log(`🔑 IronClaw API Token: ${IRONCLAW_API_TOKEN ? "configured" : "not configured"}`);
console.log(`📱 Feishu App ID: ${FEISHU_APP_ID ? "configured" : "not configured"}`);
console.log(`🔐 Feishu App Secret: ${FEISHU_APP_SECRET ? "configured" : "not configured"}`);
console.log(`🔧 Encrypt Key: ${ENCRYPT_KEY ? "configured" : "not configured"}`);
console.log(`🔑 Verification Token: ${VERIFICATION_TOKEN ? "configured" : "not configured"}`);

serve({
  fetch: app.fetch,
  port: PORT,
});
