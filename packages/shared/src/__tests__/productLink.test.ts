import { describe, expect, it } from "vitest";
import { buildProductDemo, productDemoComment, productLink, tagProductUrls, PRODUCT_FEATURES, PRODUCT_BUSINESSES } from "../index.js";

describe("productLink", () => {
  it("adds source, social medium and the shorts campaign", () => {
    expect(productLink({ source: "tiktok" })).toBe("https://reelmino.com/?utm_source=tiktok&utm_medium=social&utm_campaign=shorts");
    expect(productLink({ source: "youtube", content: "description" })).toContain("utm_content=description");
  });

  it("tags only bare reelmino.com links", () => {
    const text = "Make yours free: https://reelmino.com\nMore: https://reelmino.com/pricing and https://reelmino.com/?utm_source=x";
    const tagged = tagProductUrls(text, { source: "telegram" });
    expect(tagged).toContain("https://reelmino.com/?utm_source=telegram&utm_medium=social&utm_campaign=shorts\nMore");
    expect(tagged).toContain("https://reelmino.com/pricing and");
    expect(tagged).toContain("https://reelmino.com/?utm_source=x");
  });

  it("tags the YouTube comment and the product Short description", () => {
    expect(productDemoComment("A bakery sentence")).toContain("utm_source=youtube");
    const demo = buildProductDemo(PRODUCT_FEATURES[0]!, PRODUCT_BUSINESSES[0]!);
    expect(demo.description).toContain("utm_source=youtube");
    expect(demo.comment).toContain("utm_content=pinned-comment");
  });
});
