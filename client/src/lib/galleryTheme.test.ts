import { describe, expect, it } from "vitest";
import { getPhotoUploadLimit, MAX_ITEM_PHOTOS } from "./photoGallery";
import { resolveInitialTheme, toggleAppTheme } from "./theme";

describe("photo gallery capacity", () => {
  it("limits uploads to the remaining slots of an eight-photo carousel", () => {
    expect(MAX_ITEM_PHOTOS).toBe(8);
    expect(getPhotoUploadLimit(6, 4)).toBe(2);
    expect(getPhotoUploadLimit(8, 1)).toBe(0);
    expect(getPhotoUploadLimit(0, 3)).toBe(3);
  });
});

describe("theme preference", () => {
  it("uses an explicit saved choice before system preference and toggles predictably", () => {
    expect(resolveInitialTheme("light", true, "dark")).toBe("light");
    expect(resolveInitialTheme(null, true, "light")).toBe("dark");
    expect(toggleAppTheme("dark")).toBe("light");
  });
});
