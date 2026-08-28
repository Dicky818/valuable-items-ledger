import { z } from "zod";
import { invokeLLM } from "./_core/llm";

const optionalIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const confidenceSchema = z.enum(["high", "medium", "low"]);
const fieldConfidenceSchema = z.object({
  merchantName: confidenceSchema,
  purchaseAmount: confidenceSchema,
  currency: confidenceSchema,
  purchaseDate: confidenceSchema,
}).default({ merchantName: "medium", purchaseAmount: "medium", currency: "medium", purchaseDate: "medium" });
const lineFieldConfidenceSchema = z.object({
  name: confidenceSchema,
  purchaseAmount: confidenceSchema,
}).default({ name: "medium", purchaseAmount: "medium" });

export const receiptSuggestionSchema = z.object({
  merchantName: z.string().max(120).nullable(),
  purchaseAmount: z.number().nonnegative().max(9999999999.99).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  purchaseDate: optionalIsoDate,
  lineItems: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    quantity: z.number().int().positive().max(99),
    purchaseAmount: z.number().positive().max(9999999999.99).nullable(),
    fieldConfidence: lineFieldConfidenceSchema,
    evidence: z.array(z.string().max(120)).max(2),
  })).max(20),
  fieldConfidence: fieldConfidenceSchema,
  confidence: confidenceSchema,
  evidence: z.array(z.string().max(160)).max(4),
});

export type ReceiptSuggestion = z.infer<typeof receiptSuggestionSchema>;

const receiptOutputSchema = {
  name: "receipt_suggestion",
  strict: true,
  schema: {
    type: "object",
    properties: {
      merchantName: { type: ["string", "null"] },
      purchaseAmount: { type: ["number", "null"] },
      currency: { type: ["string", "null"] },
      purchaseDate: { type: ["string", "null"] },
      lineItems: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            quantity: { type: "integer" },
            purchaseAmount: { type: ["number", "null"] },
            fieldConfidence: {
              type: "object",
              properties: {
                name: { type: "string", enum: ["high", "medium", "low"] },
                purchaseAmount: { type: "string", enum: ["high", "medium", "low"] },
              },
              required: ["name", "purchaseAmount"],
              additionalProperties: false,
            },
            evidence: { type: "array", items: { type: "string" }, maxItems: 2 },
          },
          required: ["name", "quantity", "purchaseAmount", "fieldConfidence", "evidence"],
          additionalProperties: false,
        },
      },
      fieldConfidence: {
        type: "object",
        properties: {
          merchantName: { type: "string", enum: ["high", "medium", "low"] },
          purchaseAmount: { type: "string", enum: ["high", "medium", "low"] },
          currency: { type: "string", enum: ["high", "medium", "low"] },
          purchaseDate: { type: "string", enum: ["high", "medium", "low"] },
        },
        required: ["merchantName", "purchaseAmount", "currency", "purchaseDate"],
        additionalProperties: false,
      },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
      evidence: { type: "array", items: { type: "string" }, maxItems: 4 },
    },
    required: ["merchantName", "purchaseAmount", "currency", "purchaseDate", "lineItems", "fieldConfidence", "confidence", "evidence"],
    additionalProperties: false,
  },
} as const;

function parseReceiptContent(content: string) {
  const candidate = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  return receiptSuggestionSchema.parse(JSON.parse(candidate));
}

function getReceiptPayload(response: Awaited<ReturnType<typeof invokeLLM>>) {
  const message = response.choices[0]?.message;
  const toolArguments = message?.tool_calls?.find(call => call.function.name === "submit_receipt_suggestion")?.function.arguments;
  if (typeof toolArguments === "string") return toolArguments;
  if (typeof message?.content === "string") return message.content;
  return null;
}

function hasReceiptData(suggestion: ReceiptSuggestion) {
  return Boolean(suggestion.merchantName || suggestion.purchaseAmount !== null || suggestion.purchaseDate || suggestion.lineItems.length > 0);
}

const receiptMessages = (dataUrl: string) => [
  {
    role: "system" as const,
    content:
      "你是保守且精確的收據資訊擷取助手。從圖片擷取清晰可讀的商家名稱、已付款或應付總額、幣別、交易日期，以及真正購買的明細品項。收據層級 purchaseAmount 僅能採用標示為總計、應付、實付或 Total 的最終金額，不可使用單項價格、找零、稅額或折扣。lineItems 只可列出明確的商品或服務；不得列入稅額、折扣、運費、找零、付款工具、會員點數或無法辨識的列。每個明細的 purchaseAmount 應是該列最終小計；若無法明確讀取則填 null，絕不可從總額猜測或平均分攤。merchantName 必須是收據抬頭的商家名稱。若任何欄位不清楚、格式歧義或收據不是交易收據，一律填 null；lineItems 則回傳空陣列；不可猜測。日期必須換成 YYYY-MM-DD，無法判斷年份則填 null。所有欄位都必須存在，證據請用繁體中文的可讀字詞描述。fieldConfidence 與每個明細的 fieldConfidence 必須逐欄回傳 high、medium 或 low；清晰無歧義才可標示 high，可能受模糊、截斷或格式影響時標示 low。",
  },
  {
    role: "user" as const,
    content: [
      { type: "text" as const, text: "請從這張收據擷取可供使用者核對的商家、總金額、幣別、購買日期與實際購買的明細品項。" },
      { type: "image_url" as const, image_url: { url: dataUrl, detail: "high" as const } },
    ],
  },
];

export async function analyzeReceipt(input: { dataUrl: string }): Promise<ReceiptSuggestion> {
  // Gemini is the primary vision extractor. Its strict schema and a larger budget
  // prevent multi-line receipts from being truncated mid-string.
  try {
    const response = await invokeLLM({
      model: "gemini-3-flash-preview",
      maxTokens: 3200,
      messages: receiptMessages(input.dataUrl),
      response_format: { type: "json_schema", json_schema: receiptOutputSchema },
    });
    const content = getReceiptPayload(response);
    if (content) {
      const suggestion = parseReceiptContent(content);
      if (hasReceiptData(suggestion)) return suggestion;
    }
  } catch {
    console.warn("[ReceiptVision] Primary structured vision response was unusable; trying the fallback.");
  }

  // The secondary vision model keeps JSON Schema output but avoids tool-call
  // envelopes, which some provider adapters omit from the returned message.
  const fallback = await invokeLLM({
    model: "gpt-5-mini",
    maxTokens: 3200,
    messages: receiptMessages(input.dataUrl),
    response_format: { type: "json_schema", json_schema: receiptOutputSchema },
  });
  const content = getReceiptPayload(fallback);
  if (!content) throw new Error("收據辨識未傳回可用結果，請重新拍攝清晰收據或手動填寫。");
  try {
    return parseReceiptContent(content);
  } catch {
    throw new Error("收據辨識結果格式不完整，請重新拍攝清晰收據或手動填寫。");
  }
}
