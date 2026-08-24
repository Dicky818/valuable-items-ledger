export const MAX_ITEM_PHOTOS = 8;

export function getPhotoUploadLimit(currentPhotoCount: number, selectedFileCount: number) {
  const remaining = Math.max(0, MAX_ITEM_PHOTOS - Math.max(0, currentPhotoCount));
  return Math.min(remaining, Math.max(0, selectedFileCount));
}
