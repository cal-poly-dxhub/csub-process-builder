// What a process's Autofill answers depend on, as one string: every form field (its name, label,
// type, help and options), each form's own help, the questions' option values and where they go,
// the rules on the arrows and where they go, and the facts those rules read. Titles, text, cards,
// links, option and arrow labels are wording the answers don't depend on, so changing them doesn't
// cost a new set (server/samples.ts keeps them by this; src/demo.ts too, for the visit).

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const routes = (x: unknown) => list(x).map((a) => (isObj(a) ? { value: a.value, to: a.to, when: a.when } : a));

export function formOf(process: unknown): string {
  if (!isObj(process)) return JSON.stringify(process ?? null);
  const blocks = list(process.blocks).map((b) =>
    isObj(b)
      ? {
          id: b.id,
          type: b.type,
          ...(b.type === "fields" ? { help: b.help, fields: b.fields } : {}),
          ...(b.type === "question" ? { options: routes(b.options) } : {}),
          arrows: routes(b.arrows),
        }
      : b,
  );
  return JSON.stringify({ start: process.start, facts: process.facts, blocks });
}

// The same, from the page's text; text that doesn't parse is its own key.
export function formKey(json: string): string {
  try {
    return formOf(JSON.parse(json));
  } catch {
    return json;
  }
}
