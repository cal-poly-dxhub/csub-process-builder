import { describe, expect, test } from "vitest";
import studentHire from "../examples/student-hire.json";
import { check } from "../src/check.ts";
import { run, type Line } from "../src/engine.ts";
import { environment, fill } from "../src/formula.ts";

const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const shown = (formula: string, values: Record<string, unknown> = {}) => fill(`{{${formula}}}`, values, environment(studentHire));

describe("numbers in text and forms", () => {
  test("a form field can be worked out from the answers, rounded and formatted", () => {
    const p = copy(studentHire);
    p.blocks.find((b) => b.id === "fill_105")!.map = [
      { field: "hours_per_week", value: "{{hours_per_week * 2}}" },
      { field: "pay_rate", value: "{{hours_per_week * pay_rate}}" },
      { field: "position_title", value: "{{money(hours_per_week * pay_rate * 1000)}}" },
      { field: "account_string", value: "{{fixed(pay_rate, 2)}}" },
    ];
    const notebook: Line[] = [
      { block: "kind", answer: "new" },
      { block: "funding", answer: "grant" },
      { block: "together", answer: "yes" },
      { block: "details", answer: { position_title: "Lab", department: "chemistry", hours_per_week: 3, pay_rate: 1.15, start_date: "2026-10-19", end_date: "2027-05-28", account_string: "1" } },
    ];
    expect(check(p).filter((x) => x.level === "error")).toEqual([]);
    const fillStep = run(p, notebook).steps.find((s) => s.kind === "fill");
    expect(fillStep && "values" in fillStep && fillStep.values).toEqual([
      { field: "hours_per_week", value: "6" },
      { field: "pay_rate", value: "3.45" }, // 3 * 1.15 is 3.4499999999999997 in a double
      { field: "position_title", value: "$3,450.00" },
      { field: "account_string", value: "1.15" },
    ]);
  });

  test("round, floor and ceil, like a spreadsheet", () => {
    expect(shown("round(2.5)")).toBe("3");
    expect(shown("round(-2.5)")).toBe("-3");
    expect(shown("round(1.005, 2)")).toBe("1.01");
    expect(shown("round(hours_per_week * pay_rate, 1)", { hours_per_week: 3, pay_rate: 1.15 })).toBe("3.5");
    expect(shown("round(7)")).toBe("7");
    expect(shown("floor(hours_per_week * 1.15)", { hours_per_week: 3 })).toBe("3");
    expect(shown("ceil(hours_per_week * 0.1 * 10)", { hours_per_week: 3 })).toBe("3");
    expect(shown("ceil(hours_per_week / 7)", { hours_per_week: 15 })).toBe("3");
  });

  test("fixed and money make text with the decimals a form wants", () => {
    expect(shown("fixed(pay_rate, 2)", { pay_rate: 17.5 })).toBe("17.50");
    expect(shown("fixed(pay_rate, 0)", { pay_rate: 17.5 })).toBe("18");
    expect(shown("money(pay_rate * 100)", { pay_rate: 17.5 })).toBe("$1,750.00");
    expect(shown("money(0 - pay_rate)", { pay_rate: 17.499 })).toBe("-$17.50");
    expect(shown("money(5)")).toBe("$5.00");
  });

  test("a decimal shows without its noise, and a whole number with every digit", () => {
    expect(shown("pay_rate * 3", { pay_rate: 0.1 })).toBe("0.3");
    expect(fill("{{pay_rate}}", { pay_rate: 1234567890123456 })).toBe("1234567890123456");
  });

  test("the checker reports a call that can't work", () => {
    const p = copy(studentHire);
    const map = p.blocks.find((b) => b.id === "fill_105")!.map!;
    map[0].value = "{{money(position_title)}}";
    map[1].value = "{{round(pay_rate, 2.5)}}";
    expect(check(p).map((x) => x.message)).toEqual([
      "{{money(position_title)}} can't be worked out: found no matching overload for 'money(string)'",
      "{{round(pay_rate, 2.5)}} can't be worked out: found no matching overload for 'round(double, double)'",
    ]);
  });
});
