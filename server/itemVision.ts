import { z } from "zod";
import { invokeLLM } from "./_core/llm";

const optionalIsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();

export const itemPhotoSuggestionSchema = z.object({
  name: z.string().max(100).nullable(),
  categoryName: z.string().max(50).nullable(),
  brand: z.string().max(80).nullable(),
  model: z.string().max(100).nullable(),
  purchaseAmount: z.number().nonnegative().max(9999999999.99).nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  purchaseDate: optionalIsoDate,
  warrantyExpiryDate: optionalIsoDate,
  note: z.string().max(500).nullable(),
  confidence: z.enum(["high", "medium", "low"]),
  evidence: z.array(z.string().max(160)).max(4),
});

export type ItemPhotoSuggestion = z.infer<typeof itemPhotoSuggestionSchema>;

export async function analyzeItemPhoto(input: {
  dataUrl: string;
  categoryNames: string[];
}): Promise<ItemPhotoSuggestion> {
  const response = await invokeLLM({
    model: "gemini-3-flash-preview",
    max_tokens: 1200,
    messages: [
      {
        role: "system",
        content:
          "你是個人貴重物品帳本的保守型照片辨識助手。只傳回照片或收據中能直接看見、能合理辨識的內容。不可臆測購買金額、購買日期、保固到期日、品牌或型號；看不出來一律填 null。categoryName 只能選擇使用者提供的分類名稱之一。amount 只有在明確可辨識為購買或標價時才可填。內容以繁體中文為主，JSON 中所有欄位都必須存在。",
      },
      {
        role: "user",
        content: [
          { type: "text", text: `可選分類：${input.categoryNames.join("、") || "其他"}。請分析此物品照片，並輸出可供使用者確認的表單建議。` },
          { type: "image_url", image_url: { url: input.dataUrl, detail: "high" } },
        ],
      },
    ],
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "item_photo_suggestion",
        strict: true,
        schema: {
          type: "object",
          properties: {
            name: { type: ["string", "null"] },
            categoryName: { type: ["string", "null"] },
            brand: { type: ["string", "null"] },
            model: { type: ["string", "null"] },
            purchaseAmount: { type: ["number", "null"] },
            currency: { type: ["string", "null"] },
            purchaseDate: { type: ["string", "null"] },
            warrantyExpiryDate: { type: ["string", "null"] },
            note: { type: ["string", "null"] },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            evidence: { type: "array", items: { type: "string" }, maxItems: 4 },
          },
          required: ["name", "categoryName", "brand", "model", "purchaseAmount", "currency", "purchaseDate", "warrantyExpiryDate", "note", "confidence", "evidence"],
          additionalProperties: false,
        },
      },
    },
  });

  const content = response.choices[0]?.message.content;
  if (typeof content !== "string") throw new Error("照片辨識未傳回可用結果。");
  return itemPhotoSuggestionSchema.parse(JSON.parse(content));
}
