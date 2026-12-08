import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AIEndpoint } from "../types";

const mocks = vi.hoisted(() => ({
  getPlatformService: vi.fn(),
  fetchChatGPTModels: vi.fn(),
  createChatModelFromEndpoint: vi.fn(),
  getEndpointFetch: vi.fn(),
}));

vi.mock("../services/platform", () => ({
  getPlatformService: mocks.getPlatformService,
}));

vi.mock("./llm-provider", () => ({
  createChatModelFromEndpoint: mocks.createChatModelFromEndpoint,
  getEndpointFetch: mocks.getEndpointFetch,
}));

import { testAIEndpoint } from "./test-endpoint";

function makeChatGPTEndpoint(overrides: Partial<AIEndpoint> = {}): AIEndpoint {
  return {
    id: "chatgpt-plan",
    name: "ChatGPT 计划额度",
    provider: "chatgpt",
    apiKey: "",
    baseUrl: "https://api.openai.com/v1",
    useExactRequestUrl: false,
    models: [],
    modelsFetched: false,
    ...overrides,
  };
}

describe("testAIEndpoint ChatGPT plan provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPlatformService.mockReturnValue({
      fetchChatGPTModels: mocks.fetchChatGPTModels,
    });
  });

  it("resolves an empty model list through the authenticated desktop bridge", async () => {
    mocks.fetchChatGPTModels.mockResolvedValue(["gpt-5.4"]);
    const invoke = vi.fn().mockResolvedValue("OK");
    mocks.createChatModelFromEndpoint.mockResolvedValue({ invoke });

    const result = await testAIEndpoint(makeChatGPTEndpoint());

    expect(mocks.fetchChatGPTModels).toHaveBeenCalledOnce();
    expect(mocks.createChatModelFromEndpoint).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "chatgpt" }),
      "gpt-5.4",
      { streaming: true },
    );
    expect(invoke).toHaveBeenCalledWith("Reply with OK.");
    expect(result).toEqual({
      modelCount: 1,
      testedModel: "gpt-5.4",
      requestUrl: "https://api.openai.com/v1/responses",
    });
  });

  it("preserves connection errors from the desktop bridge", async () => {
    mocks.fetchChatGPTModels.mockRejectedValue("请先在 AI 设置中连接 ChatGPT 计划额度");

    await expect(testAIEndpoint(makeChatGPTEndpoint())).rejects.toBe(
      "请先在 AI 设置中连接 ChatGPT 计划额度",
    );
    expect(mocks.createChatModelFromEndpoint).not.toHaveBeenCalled();
  });
});
