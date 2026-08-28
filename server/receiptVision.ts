import { z } from "zod";
import { invokeLLM } from "./_core/llm";

const optionalIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const receiptSuggestionSchema = z.object({
  merchantName: z.string().max(120).nullable(),
  purchaseAmount: z.number().nonnegative().max(9999999999.99).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  purchaseDate: optionalIsoDate,
  lineItems: z.array(z.object({
    name: z.string().trim().min(1).max(100),
    quantity: z.number().int().positive().max(99),
    purchaseAmount: z.number().positive().max(9999999999.99).nullable(),
    evidence: z.array(z.string().max(120)).max(2),
  })).max(20),
  confidence: z.enum(["high", "medium", "low"]),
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
            evidence: { type: "array", items: { type: "string" }, maxItems: 2 },
          },
          required: ["name", "quantity", "purchaseAmount", "evidence"],
          additionalProperties: false,
        },
      },
      confidence: { type: "string", enum: ["high", "medium", "low"] },
      evidence: { type: "array", items: { type: "string" }, maxItems: 4 },
    },
    required: ["merchantName", "purchaseAmount", "currency", "purchaseDate", "lineItems", "confidence", "evidence"],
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

export async function analyzeReceipt(input: { dataUrl: string }): Promise<ReceiptSuggestion> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const response = await invokeLLM({
      model: "gpt-5-mini",
      maxTokens: 3200,
      messages: [
        {
          role: "system",
          content:
            "你是保守且精確的收據資訊擷取助手。從圖片擷取清晰可讀的商家名稱、已付款或應付總額、幣別、交易日期，以及真正購買的明細品項。收據層級 purchaseAmount 僅能採用標示為總計、應付、實付或 Total 的最終金額，不可使用單項價格、找零、稅額或折扣。lineItems 只可列出明確的商品或服務；不得列入稅額、折扣、運費、找零、付款工具、會員點數或無法辨識的列。每個明細的 purchaseAmount 應是該列最終小計；若無法明確讀取則填 null，絕不可從總額猜測或平均分攤。merchantName 必須是收據抬頭的商家名稱。若任何欄位不清楚、格式歧義或收據不是交易收據，一律填 null；lineItems 則回傳空陣列；不可猜測。日期必須換成 YYYY-MM-DD，無法判斷年份則填 null。所有欄位都必須存在，證據請用繁體中文的可讀字詞描述。務必呼叫指定工具，且只傳入符合工具參數的值。",
        },
        {
          role: "user",
          content: [
            { type: "text", text: "請從這張收據擷取可供使用者核對的商家、總金額、幣別、購買日期與實際購買的明細品項。" },
            { type: "image_url", image_url: { url: input.dataUrl, detail: "high" } },
          ],
        },
      ],
      tools: [{
        type: "function",
        function: {
          name: "submit_receipt_suggestion",
          description: "提交從收據圖片擷取的保守結構化建議。",
          parameters: receiptOutputSchema.schema,
        },
      }],
      toolChoice: { name: "submit_receipt_suggestion" },
    });
    const content = getReceiptPayload(response);
    if (!content) continue;
    try {
      return parseReceiptContent(content);
    } catch (error) {
      if (attempt === 0) {
        console.warn("[ReceiptVision] Invalid structured model response; retrying once.");
        continue;
      }
      throw new Error("收據辨識結果格式不完整，請重新拍攝清晰收據或手動填寫。");
    }
  }
  throw new Error("收據辨識未傳回可用結果，請重新拍攝清晰收據或手動填寫。");
}
