import { z } from "zod";
import { invokeLLM } from "./_core/llm";

const optionalIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const receiptSuggestionSchema = z.object({
  merchantName: z.string().max(120).nullable(),
  purchaseAmount: z.number().nonnegative().max(9999999999.99).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  purchaseDate: optionalIsoDate,
  confidence: z.enum(["high", "medium", "low"]),
  evidence: z.array(z.string().max(160)).max(4),
});

export type ReceiptSuggestion = z.infer<typeof receiptSuggestionSchema>;

export async function analyzeReceipt(input: { dataUrl: string }): Promise<ReceiptSuggestion> {
  const response = await invokeLLM({
    model: "gemini-3-flash-preview",
    max_tokens: 900,
    messages: [
      {
        role: "system",
        content:
          "你是保守且精確的收據資訊擷取助手。只擷取圖片上清晰可讀的商家名稱、已付款或應付總額、幣別與交易日期。purchaseAmount 僅能採用標示為總計、應付、實付或 Total 的最終金額，不可使用單項價格、找零、稅額或折扣。merchantName 必須是收據抬頭的商家名稱。若任何欄位不清楚、格式歧義或收據不是交易收據，一律填 null；不可猜測。日期必須換成 YYYY-MM-DD，無法判斷年份則填 null。所有欄位都必須存在，內容以繁體中文描述證據。",
      },
      {
        role: "user",
        content: [
          { type: "text", text: "請從這張收據擷取可供使用者核對的商家、總金額、幣別與購買日期。" },
          { type: "image_url", image_url: { url: input.dataUrl, detail: "high" } },
        ],
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "receipt_suggestion",
        strict: true,
        schema: {
          type: "object",
          properties: {
            merchantName: { type: ["string", "null"] },
            purchaseAmount: { type: ["number", "null"] },
            currency: { type: ["string", "null"] },
            purchaseDate: { type: ["string", "null"] },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            evidence: { type: "array", items: { type: "string" }, maxItems: 4 },
          },
          required: ["merchantName", "purchaseAmount", "currency", "purchaseDate", "confidence", "evidence"],
          additionalProperties: false,
        },
      },
    },
  });
  const content = response.choices[0]?.message.content;
  if (typeof content !== "string") throw new Error("收據辨識未傳回可用結果。");
  return receiptSuggestionSchema.parse(JSON.parse(content));
}
