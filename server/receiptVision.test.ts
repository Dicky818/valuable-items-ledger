import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeLLM } = vi.hoisted(() => ({ invokeLLM: vi.fn() }));
vi.mock("./_core/llm", () => ({ invokeLLM }));

import { analyzeReceipt } from "./receiptVision";

const image = { dataUrl: "data:image/webp;base64,AAAAAAAAAAAAAAAAAAAAAAAA" };
const validContent = JSON.stringify({
  merchantName: "Demo Archive Store",
  purchaseAmount: 1300,
  currency: "HKD",
  purchaseDate: "2026-08-24",
  lineItems: [{ name: "Travel Watch", quantity: 1, purchaseAmount: 1000, evidence: ["Travel Watch"] }],
  confidence: "high",
  evidence: ["TOTAL HKD 1,300.00"],
});

describe("analyzeReceipt", () => {
  beforeEach(() => invokeLLM.mockReset());

  it("retries once when a malformed structured response cannot be parsed", async () => {
    invokeLLM
      .mockResolvedValueOnce({ choices: [{ message: { content: '{"merchantName":"Demo' } }] })
      .mockResolvedValueOnce({ choices: [{ message: { content: validContent } }] });

    await expect(analyzeReceipt(image)).resolves.toMatchObject({ merchantName: "Demo Archive Store", purchaseAmount: 1300, currency: "HKD", purchaseDate: "2026-08-24" });
    expect(invokeLLM).toHaveBeenCalledTimes(2);
    expect(invokeLLM).toHaveBeenLastCalledWith(expect.objectContaining({ model: "gpt-5-mini", maxTokens: 3200, toolChoice: { name: "submit_receipt_suggestion" } }));
  });

  it("returns a controlled manual-entry error after a second malformed response", async () => {
    invokeLLM.mockResolvedValue({ choices: [{ message: { content: "not valid JSON" } }] });

    await expect(analyzeReceipt(image)).rejects.toThrow("收據辨識結果格式不完整，請重新拍攝清晰收據或手動填寫。");
    expect(invokeLLM).toHaveBeenCalledTimes(2);
  });

  it("accepts a valid JSON Schema response even when wrapped in a code fence", async () => {
    invokeLLM.mockResolvedValue({ choices: [{ message: { content: `\`\`\`json\n${validContent}\n\`\`\`` } }] });

    await expect(analyzeReceipt(image)).resolves.toMatchObject({ merchantName: "Demo Archive Store", lineItems: [expect.objectContaining({ name: "Travel Watch" })] });
  });

  it("uses forced tool arguments when the primary extractor returns no usable values", async () => {
    invokeLLM
      .mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify({ merchantName: null, purchaseAmount: null, currency: null, purchaseDate: null, lineItems: [], confidence: "low", evidence: [] }) } }] })
      .mockResolvedValueOnce({
        choices: [{
          message: {
            content: "",
            tool_calls: [{ id: "receipt-1", type: "function", function: { name: "submit_receipt_suggestion", arguments: validContent } }],
          },
        }],
      });

    await expect(analyzeReceipt(image)).resolves.toMatchObject({ merchantName: "Demo Archive Store", purchaseAmount: 1300 });
    expect(invokeLLM).toHaveBeenCalledTimes(2);
    expect(invokeLLM).toHaveBeenLastCalledWith(expect.objectContaining({ model: "gpt-5-mini", maxTokens: 3200, toolChoice: { name: "submit_receipt_suggestion" } }));
  });
});
