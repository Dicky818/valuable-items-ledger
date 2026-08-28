import type { CompressedPhoto } from "./photoAutofillFlow";

export type ReceiptSuggestion = {
  merchantName: string | null;
  purchaseAmount: number | null;
  currency: string | null;
  purchaseDate: string | null;
  lineItems?: { name: string; quantity: number; purchaseAmount: number | null; fieldConfidence: { name: "high" | "medium" | "low"; purchaseAmount: "high" | "medium" | "low" }; evidence: string[] }[];
  fieldConfidence: { merchantName: "high" | "medium" | "low"; purchaseAmount: "high" | "medium" | "low"; currency: "high" | "medium" | "low"; purchaseDate: "high" | "medium" | "low" };
  confidence: "high" | "medium" | "low";
  evidence: string[];
  historyId?: number | null;
};

export type ReceiptAutofillDraft = {
  merchantName: string;
  purchaseAmount: string;
  currency: string;
  purchaseDate: string;
  note: string;
};

export type ReceiptAutofillResult<T extends ReceiptAutofillDraft> =
  | { state: "suggested"; draft: T; suggestion: ReceiptSuggestion }
  | { state: "manual"; draft: T; error: string };

export function applyReceiptSuggestion<T extends ReceiptAutofillDraft>(draft: T, suggestion: ReceiptSuggestion): T {
  return {
    ...draft,
    merchantName: suggestion.merchantName || draft.merchantName,
    purchaseAmount: suggestion.purchaseAmount !== null ? String(suggestion.purchaseAmount) : draft.purchaseAmount,
    currency: suggestion.currency || draft.currency,
    purchaseDate: suggestion.purchaseDate || draft.purchaseDate,
  };
}

export async function prepareReceiptAutofill<T extends ReceiptAutofillDraft>(input: {
  photo: CompressedPhoto;
  draft: T;
  analyze: (photo: CompressedPhoto) => Promise<ReceiptSuggestion>;
}): Promise<ReceiptAutofillResult<T>> {
  try {
    const suggestion = await input.analyze(input.photo);
    return { state: "suggested", draft: applyReceiptSuggestion(input.draft, suggestion), suggestion };
  } catch (error) {
    return { state: "manual", draft: input.draft, error: error instanceof Error ? error.message : "收據辨識暫時無法完成" };
  }
}
