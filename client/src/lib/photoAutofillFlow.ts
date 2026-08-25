import { applyPhotoAutofillSuggestion, type PhotoAutofillDraft, type PhotoAutofillSuggestion } from "./photoSuggestion";

export type CompressedPhoto = { dataUrl: string; contentType: "image/jpeg" | "image/png" | "image/webp" };

export type PhotoAutofillResult<T extends PhotoAutofillDraft> =
  | { state: "suggested"; photo: CompressedPhoto; draft: T; suggestion: PhotoAutofillSuggestion }
  | { state: "manual"; photo: CompressedPhoto; draft: T; error: string };

export async function preparePhotoAutofill<T extends PhotoAutofillDraft>(input: {
  photo: CompressedPhoto;
  draft: T;
  categories: { id: number; name: string }[];
  analyze: (photo: CompressedPhoto) => Promise<PhotoAutofillSuggestion>;
}): Promise<PhotoAutofillResult<T>> {
  try {
    const suggestion = await input.analyze(input.photo);
    return {
      state: "suggested",
      photo: input.photo,
      draft: applyPhotoAutofillSuggestion(input.draft, suggestion, input.categories),
      suggestion,
    };
  } catch (error) {
    return {
      state: "manual",
      photo: input.photo,
      draft: input.draft,
      error: error instanceof Error ? error.message : "照片辨識暫時無法完成",
    };
  }
}
