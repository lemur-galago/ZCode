// video 输入的 wire 形状测试：
// - openai-compatible: video block → {type:"video_url", video_url:{url:"data:..."}}
// - anthropic:         video block → {type:"video", source:{type:"base64",...}}
// - tool result（Read 视频）媒体拆后置 user part（全 provider kind）
// - inputFormat.supportsVideo=false 时 strip 为占位文本（wire 不出现视频内容）
import { readFile } from "node:fs/promises";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  createRegistryModelConfig,
  createRegistryProviderConfig,
  parseProviderConfig,
  parseZCodeBuiltinModelConfigRules,
} from "@zcode/provider";
import { generateText } from "ai";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ModelMessageContent, ModelMessageContentBlock } from "@zcode/contracts";
import { createGenerateTextOptions } from "../src/model/runner-options.js";
import { AiSdkModelAdapter } from "../src/model/runner.js";
import type { ResolvedAiSdkModel } from "../src/model/runner-runtime.js";
import { createTestModelProperties } from "./test-model-format.js";

const VIDEO_BASE64 = Buffer.from("fake-mp4-bytes").toString("base64");
const VIDEO_DATA_URL = `data:video/mp4;base64,${VIDEO_BASE64}`;

function videoBlock() {
  return {
    type: "video" as const,
    mediaType: "video/mp4",
    dataUrl: VIDEO_DATA_URL,
    source: {
      id: "turn-attachment-1",
      kind: "inline" as const,
      mimeType: "video/mp4",
      placeholder: "demo.mp4",
    },
  };
}

describe("Video input wire shape", () => {
  it("openai-compatible serializes video as video_url with a data URL", async () => {
    const body = await captureProviderBody("openai-compatible", {
      messages: [{ role: "user", content: [videoBlock(), { type: "text", text: "summarize" }] }],
    });

    expect(body?.messages?.[0]).toMatchObject({
      role: "user",
      content: [
        { type: "video_url", video_url: { url: VIDEO_DATA_URL } },
        { type: "text", text: "summarize" },
      ],
    });
  });

  it("anthropic serializes video as a base64 video block", async () => {
    const body = await captureProviderBody("anthropic", {
      messages: [{ role: "user", content: [videoBlock(), { type: "text", text: "summarize" }] }],
    });

    expect(body?.messages?.[0]).toMatchObject({
      role: "user",
      content: [
        {
          type: "video",
          source: { type: "base64", media_type: "video/mp4", data: VIDEO_BASE64 },
        },
        { type: "text", text: "summarize" },
      ],
    });
  });

  it("openai-compatible projects Read tool-result video into a follow-up user part", async () => {
    const body = await captureProviderBody("openai-compatible", {
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "reading" }],
          toolCalls: [{ id: "call_1", name: "Read", input: { file_path: "/tmp/demo.mp4" } }],
        },
        {
          role: "tool",
          toolCallId: "call_1",
          toolName: "Read",
          content: [videoBlock()],
        },
      ],
    });

    const messages = body?.messages as Array<Record<string, unknown>>;
    expect(messages).toBeDefined();
    const userMessages = messages.filter((message) => message.role === "user");
    const mediaUserMessage = userMessages.find((message) =>
      JSON.stringify(message).includes("Tool result media from Read:"),
    );
    expect(mediaUserMessage).toBeDefined();
    expect(JSON.stringify(mediaUserMessage)).toContain('"type":"video_url"');
  });

  it("anthropic also projects Read tool-result video into a follow-up user part", async () => {
    const body = await captureProviderBody("anthropic", {
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "reading" }],
          toolCalls: [{ id: "call_1", name: "Read", input: { file_path: "/tmp/demo.mp4" } }],
        },
        {
          role: "tool",
          toolCallId: "call_1",
          toolName: "Read",
          content: [videoBlock()],
        },
      ],
    });

    const serialized = JSON.stringify(body?.messages);
    expect(serialized).toContain("Tool result media from Read:");
    expect(serialized).toContain('"type":"video"');
    expect(serialized).toContain(VIDEO_BASE64);
  });

  it("strips video to placeholder text when the model does not support video", async () => {
    const body = await captureProviderBody("openai-compatible", {
      messages: [{ role: "user", content: [videoBlock()] }],
      supportVideo: false,
    });

    const serialized = JSON.stringify(body?.messages);
    expect(serialized).not.toContain("video_url");
    expect(serialized).toContain("does not support video input");
  });
});

describe("Video input on the OpenAI Responses API", () => {
  // The SDK of the Responses API has no video part, and unlike the ones of openai-compatible and
  // anthropic it is not patched to carry one: a video part that reaches it fails the whole request
  // before anything is sent. The format of the model alone does not keep the video away - the
  // catalog grants it to GLM, Kimi, Qwen and MiniMax by the id of the model, whatever site serves
  // them - so the route omits the video itself.
  const OMITTED = "does not support video input through the Responses API";

  it("omits a video of the user on a model that supports video", async () => {
    const body = await captureProviderBody("openai", {
      messages: [{ role: "user", content: [videoBlock(), { type: "text", text: "summarize" }] }],
      apiFormat: "openai-responses",
    });

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(VIDEO_BASE64);
    expect(serialized).toContain(OMITTED);
  });

  it("omits Read tool-result video and keeps the placeholder in the tool text", async () => {
    const body = await captureProviderBody("openai", {
      messages: [
        {
          role: "assistant",
          content: [{ type: "text", text: "reading" }],
          toolCalls: [{ id: "call_1", name: "Read", input: { file_path: "/tmp/demo.mp4" } }],
        },
        {
          role: "tool",
          toolCallId: "call_1",
          toolName: "Read",
          content: [videoBlock()],
        },
      ],
      apiFormat: "openai-responses",
    });

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(VIDEO_BASE64);
    expect(serialized).not.toContain("Tool result media from Read:");
    expect(serialized).toContain(OMITTED);
  });
});

let rules: ReturnType<typeof parseZCodeBuiltinModelConfigRules>;

describe("Video of a catalog model on a personal provider", () => {
  // The catalog grants video to glm-5v-turbo by the id of the model alone; the provider decides
  // the route, and with it whether the video is carried.
  beforeAll(async () => {
    const release = JSON.parse(
      await readFile(
        new URL("../../../../../config/provider/zcode-builtin.json", import.meta.url),
        "utf8",
      ),
    );
    rules = parseZCodeBuiltinModelConfigRules(release.config.modelConfigRules);
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["openai-chat-completions", true],
    ["openai-responses", false],
  ] as const)("carries the video of glm-5v-turbo on %s: %s", async (apiType, carried) => {
    const body = await captureRegistryBody("glm-5v-turbo", apiType, [videoBlock()]);

    expect(JSON.stringify(body).includes(VIDEO_BASE64)).toBe(carried);
  });
});

interface CaptureProviderBodyInput {
  messages: Array<{
    role: string;
    content: ModelMessageContent;
    toolCalls?: unknown[];
    toolCallId?: string;
    toolName?: string;
  }>;
  supportVideo?: boolean;
  apiFormat?: string;
}

function responsesBody(text: string) {
  return {
    id: "resp_video_wire",
    object: "response",
    created_at: 1,
    status: "completed",
    model: "glm-5v-turbo",
    output: [
      {
        id: "msg_video_wire",
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text, annotations: [] }],
      },
    ],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  };
}

async function captureRegistryBody(
  modelId: string,
  apiType: "openai-chat-completions" | "openai-responses",
  media: ModelMessageContentBlock[],
): Promise<Record<string, unknown>> {
  const baseUrl = "https://fixture.invalid/v1";
  const config = createRegistryModelConfig(
    rules.resolve({ providerId: "fixture", modelId, apiType, baseUrl }),
  );
  const provider = createRegistryProviderConfig(
    parseProviderConfig({
      group: "standard-personal",
      access: { type: "api-key", apiKey: "fixture" },
      api: { type: apiType, baseUrl },
    }),
  );
  if (!config.ok || !provider.ok) throw new Error("incomplete fixture");
  expect(config.config.properties.inputFormat.supportsVideo).toBe(true);
  let body: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    body = (await new Request(url, init).json()) as Record<string, unknown>;
    return Response.json(
      apiType === "openai-responses"
        ? responsesBody("ok")
        : {
            id: "chatcmpl-video-wire",
            model: modelId,
            choices: [{ finish_reason: "stop", message: { content: "ok", role: "assistant" } }],
          },
    );
  });
  const adapter = new AiSdkModelAdapter({ env: {}, retry: { maxAttempts: 1 } });
  const model = adapter.createModel({
    providerId: "fixture",
    modelId,
    modelConfig: config.config,
    providerConfig: provider.config,
    options: { reasoningLevel: "disabled", maxOutputTokens: 4096 },
  });
  await model.generateText({
    messages: [{ role: "user", content: [{ type: "text", text: "hi" }, ...media] }],
  });
  return body!;
}

async function captureProviderBody(
  providerKind: "anthropic" | "openai" | "openai-compatible",
  input: CaptureProviderBodyInput,
): Promise<Record<string, unknown> | undefined> {
  let capturedBody: Record<string, unknown> | undefined;
  const baseURL =
    providerKind === "anthropic"
      ? "https://example.com/v1"
      : providerKind === "openai"
        ? "https://api.openai.com/v1"
        : "https://api.example.test/v1";
  const providerId =
    providerKind === "anthropic"
      ? "custom-anthropic"
      : providerKind === "openai"
        ? "custom-openai"
        : "custom-compatible";
  const captureFetch = async (_request: RequestInfo | URL, init?: RequestInit) => {
    if (typeof init?.body !== "string") {
      throw new Error("Expected a JSON request body");
    }
    capturedBody = JSON.parse(init.body) as Record<string, unknown>;
    return new Response(
      JSON.stringify(
        providerKind === "anthropic"
          ? {
              content: [{ text: "ok", type: "text" }],
              id: "msg_video_wire",
              model: "glm-5v-turbo",
              role: "assistant",
              stop_reason: "end_turn",
              stop_sequence: null,
              type: "message",
              usage: { input_tokens: 1, output_tokens: 1 },
            }
          : providerKind === "openai"
            ? responsesBody("ok")
            : {
                choices: [{ finish_reason: "stop", message: { content: "ok", role: "assistant" } }],
                id: "chatcmpl-video-wire",
                model: "glm-5v-turbo",
              },
      ),
      { headers: { "content-type": "application/json" } },
    );
  };
  const model =
    providerKind === "anthropic"
      ? createAnthropic({ apiKey: "fake-ak", baseURL, fetch: captureFetch })("glm-5v-turbo")
      : providerKind === "openai"
        ? createOpenAI({ apiKey: "fake-ak", baseURL, fetch: captureFetch })("glm-5v-turbo")
        : createOpenAICompatible({
            apiKey: "fake-ak",
            baseURL,
            name: "video wire",
            fetch: captureFetch,
          })("glm-5v-turbo");
  const options = createGenerateTextOptions({
    includeModelIO: false,
    request: {
      messages: input.messages as never,
    },
    resolved: {
      baseURL,
      // The route tells its API format to the transform the way the execution does.
      ...(input.apiFormat ? { providerOptions: { apiFormat: input.apiFormat } } : {}),
      properties: createTestModelProperties({ supportsVideo: input.supportVideo ?? true }),
      model,
      providerKind,
      providerId,
      modelId: "glm-5v-turbo",
    } as ResolvedAiSdkModel,
    statusContext: {
      providerId,
      modelId: "glm-5v-turbo",
      providerKind,
      requestId: `req_video_wire_${providerKind}`,
      sessionId: `sess_video_wire_${providerKind}`,
      traceContext: { traceId: `trace_video_wire_${providerKind}` },
    } as never,
  });

  await generateText(options);
  return capturedBody;
}
