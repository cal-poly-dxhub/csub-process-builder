import { describe, expect, test } from "vitest";
import { brief, clock, splitSummary } from "../src/aiview.ts";

describe("the AI tab", () => {
  test("the summary, its open questions, and a remark before it", () => {
    expect(splitSummary("Summary: It fills Form 105.\nOpen questions:\n- No deadline is given.\n- Who signs\n  for a grant?")).toEqual({
      remark: "",
      summary: "It fills Form 105.",
      questions: ["No deadline is given.", "Who signs for a grant?"],
    });
    expect(splitSummary("I hit the edit limit.\n\nSummary: Two forms.\nOpen questions:\n- None")).toEqual({ remark: "I hit the edit limit.", summary: "Two forms.", questions: [] });
    expect(splitSummary("Walked every path.\n---\n**Summary:** Two forms.\n**Open questions:**\n- A")).toEqual({ remark: "Walked every path.", summary: "Two forms.", questions: ["A"] });
    expect(splitSummary("Just a sentence.")).toEqual({ remark: "", summary: "Just a sentence.", questions: [] });
  });

  test("a note in one line", () => {
    expect(brief("I'll draft the page now. Design decisions:\n- Opening info")).toBe("I'll draft the page now.");
    expect(brief("**What I have:**\n- Two forms")).toBe("What I have:");
    expect(brief("Claude Sonnet 5.5 is reading 4 documents...")).toBe("Claude Sonnet 5.5 is reading 4 documents...");
    expect(brief("x".repeat(200))).toHaveLength(122);
  });

  test("how long it took", () => {
    expect(clock(4_400)).toBe("4s");
    expect(clock(86_000)).toBe("1m 26s");
  });
});
