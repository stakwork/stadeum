import { describe, expect, it } from "vitest";

import { dataUrl, MAX_LOGO_BYTES, parseLogo } from "./org-logo";

describe("parseLogo", () => {
  it("keeps an https URL and a small image, and reads empty as clearing", () => {
    expect(parseLogo(" https://acme.test/logo.png ")).toBe("https://acme.test/logo.png");
    expect(parseLogo("data:image/png;base64,iVBORw0KGgo=")).toBe("data:image/png;base64,iVBORw0KGgo=");
    expect(parseLogo("  ")).toBe("");
  });
  it("refuses anything else", () => {
    expect(parseLogo("http://acme.test/logo.png")).toBeNull();
    expect(parseLogo("javascript:alert(1)")).toBeNull();
    expect(parseLogo("data:text/html;base64,PGI+")).toBeNull();
    expect(parseLogo("nonsense")).toBeNull();
  });
});

describe("dataUrl", () => {
  it("encodes an image and refuses other types and big files", () => {
    expect(dataUrl("image/png", new Uint8Array([1, 2, 3]))).toBe("data:image/png;base64,AQID");
    expect(dataUrl("text/html", new Uint8Array([1]))).toBeNull();
    expect(dataUrl("image/png", new Uint8Array(MAX_LOGO_BYTES + 1))).toBeNull();
  });
});
