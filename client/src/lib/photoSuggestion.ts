export type PhotoAutofillDraft = {
  name: string;
  purchaseAmount: string;
  currency: string;
  purchaseDate: string;
  warrantyExpiryDate: string;
  categoryId: string;
  note: string;
};

export type PhotoAutofillSuggestion = {
  name: string | null;
  categoryName: string | null;
  brand: string | null;
  model: string | null;
  purchaseAmount: number | null;
  currency: string | null;
  purchaseDate: string | null;
  warrantyExpiryDate: string | null;
  note: string | null;
  confidence: "high" | "medium" | "low";
  evidence: string[];
};

export function applyPhotoAutofillSuggestion<T extends PhotoAutofillDraft>(
  draft: T,
  suggestion: PhotoAutofillSuggestion,
  categories: { id: number; name: string }[],
): T {
  const category = suggestion.categoryName
    ? categories.find(entry => entry.name.trim().toLocaleLowerCase("zh-TW") === suggestion.categoryName?.trim().toLocaleLowerCase("zh-TW"))
    : undefined;
  return {
    ...draft,
    name: suggestion.name || draft.name,
    categoryId: category ? String(category.id) : draft.categoryId,
    purchaseAmount: suggestion.purchaseAmount !== null ? String(suggestion.purchaseAmount) : draft.purchaseAmount,
    currency: suggestion.currency || draft.currency,
    purchaseDate: suggestion.purchaseDate || draft.purchaseDate,
    warrantyExpiryDate: suggestion.warrantyExpiryDate || draft.warrantyExpiryDate,
    note: [draft.note, [suggestion.brand, suggestion.model].filter(Boolean).join(" "), suggestion.note].filter(Boolean).join(draft.note ? "\n" : " ").trim(),
  };
}
