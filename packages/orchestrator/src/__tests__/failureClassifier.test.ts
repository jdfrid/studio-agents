import { describe, expect, it } from "vitest";
import { ProviderError } from "@studio/shared";
import { UnrecoverableError } from "bullmq";
import { classifyStageFailure } from "../failureClassifier.js";

const PREPAY_RAW = `{
  "error": {
    "code": 402,
    "message": "Your prepayment credits are depleted. Please go to AI Studio at https://ai.studio/projects to manage your project and billing.",
    "status": "RESOURCE_EXHAUSTED"
  }
}`;

describe("classifyStageFailure", () => {
  it("sees Gemini prepay depletion behind the translated customer message", () => {
    const err = new ProviderError("הפקת הווידאו נעצרה כי ספק הרינדור אינו זמין כרגע.", {
      provider: "gemini",
      metadata: { status: 402, raw: PREPAY_RAW, kind: "billing_quota" }
    });
    expect(classifyStageFailure(err)).toEqual({ provider: "gemini", code: "billing_failure", retryable: false });
  });

  it("follows the cause of an UnrecoverableError", () => {
    const inner = new ProviderError("x", { provider: "gemini", metadata: { status: 402, raw: PREPAY_RAW } });
    const outer = new UnrecoverableError("x");
    (outer as Error & { cause?: unknown }).cause = inner;
    expect(classifyStageFailure(outer).code).toBe("billing_failure");
  });

  it("retries a plain rate limit", () => {
    const err = new ProviderError("עמוס", {
      provider: "gemini",
      metadata: { status: 429, raw: '{"error":{"code":429,"message":"Quota exceeded for requests per minute","status":"RESOURCE_EXHAUSTED"}}', kind: "rate_limit" }
    });
    expect(classifyStageFailure(err)).toMatchObject({ code: "billing_quota", retryable: true });
  });

  it("retries 5xx and timeouts", () => {
    expect(classifyStageFailure(new Error("HTTP 503 for https://generativelanguage.googleapis.com/v1beta/models/x: overloaded")).retryable).toBe(true);
    expect(classifyStageFailure(new Error("This operation was aborted")).retryable).toBe(true);
  });

  it("does not retry HeyGen or fal balance errors", () => {
    expect(
      classifyStageFailure(new Error('HTTP 402 for https://api.heygen.com/v3/models/videos: {"error":{"code":"insufficient_credit"}}'))
    ).toEqual({ provider: "heygen", code: "billing_failure", retryable: false });
    expect(
      classifyStageFailure(new Error('HTTP 403 for https://queue.fal.run/fal-ai/x: {"detail":"User is locked. Reason: Exhausted balance."}'))
    ).toMatchObject({ provider: "fal", code: "billing_failure", retryable: false });
  });

  it("does not retry a model-not-found 404 or a content block", () => {
    expect(classifyStageFailure(new Error("HTTP 404 for https://generativelanguage.googleapis.com/v1beta/models/veo: not found")).retryable).toBe(false);
    expect(
      classifyStageFailure(new Error('HTTP 400 {"error":{"message":"Input blocked: real people\'s names","code":"content_blocked"}}'))
    ).toMatchObject({ code: "content_blocked", retryable: false });
  });

  it("retries a model reply that broke the output schema", () => {
    const zod = Object.assign(new Error('[{"code": "too_big","maximum": 200}]'), { name: "ZodError" });
    expect(classifyStageFailure(zod)).toMatchObject({ code: "validation_failure", retryable: true });
  });
});
