// Settings, for builders. Its one section so far is People: who can sign in, and inviting
// someone. Cognito emails the person a temporary password; they choose their own the first time
// they sign in.

import { api, type Person } from "./api.ts";
import { el } from "./ui.ts";

export function mountPeople(root: HTMLElement, home: () => void): { show(): Promise<void> } {
  const email = el("input", { type: "email", required: true, placeholder: "name@csub.edu", autocomplete: "off", "aria-label": "Email address" });
  const builder = el("input", { type: "checkbox" });
  const note = el("p", { class: "ppl-note" });
  const rows = el("tbody");
  const form = el(
    "form",
    { class: "ppl-invite" },
    el("div", { class: "ppl-field" }, el("label", {}, "Email address"), email),
    el("label", { class: "ppl-check" }, builder, " Builder: can build, publish and invite"),
    el("button", { type: "submit", class: "primary" }, "Send invitation"),
    note,
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    note.className = "ppl-note";
    note.textContent = "Sending...";
    try {
      const person = await api.invite(email.value, builder.checked);
      note.textContent = `Invited ${person.email}. They'll get an email with a temporary password.`;
      email.value = "";
      builder.checked = false;
      await show();
    } catch (err) {
      note.className = "ppl-note err";
      note.textContent = (err as Error).message;
    }
  });

  const draw = (people: Person[]) => {
    rows.replaceChildren(
      ...people.map((p) =>
        el(
          "tr",
          {},
          el("td", {}, p.email),
          el("td", {}, p.builder ? "Builder" : "Processes only"),
          el("td", { class: "muted" }, p.status),
          el(
            "td",
            {},
            el(
              "button",
              {
                type: "button",
                class: "ppl-toggle",
                onclick: async () => {
                  try {
                    await api.setBuilder(p.email, !p.builder);
                    await show();
                  } catch (err) {
                    note.className = "ppl-note err";
                    note.textContent = (err as Error).message;
                  }
                },
              },
              p.builder ? "Make Processes only" : "Make a builder",
            ),
          ),
        ),
      ),
    );
  };

  root.replaceChildren(
    el(
      "div",
      { class: "ppl" },
      el(
        "nav",
        { class: "lib-crumbs", "aria-label": "Where you are" },
        el("button", { type: "button", class: "lib-crumb", onclick: home }, "Home"),
        el("span", { class: "lib-crumb-sep", "aria-hidden": "true" }, "/"),
        el("span", { class: "lib-crumb-here" }, "Settings"),
      ),
      el("h1", {}, "Settings"),
      el("h2", { class: "ppl-part" }, "People"),
      el("p", { class: "ppl-lead" }, "Everyone who can sign in. Builders build and publish processes and invite people; everyone else gets the Processes screen."),
      el("section", { class: "ppl-section" }, el("h3", {}, "Invite someone"), form),
      el(
        "section",
        { class: "ppl-section" },
        el("h3", {}, "Who's here"),
        el("table", { class: "ppl-table" }, el("thead", {}, el("tr", {}, el("th", {}, "Email"), el("th", {}, "Can"), el("th", {}, "Status"), el("th", {}, ""))), rows),
      ),
    ),
  );

  async function show() {
    try {
      draw(await api.people());
    } catch (err) {
      note.className = "ppl-note err";
      note.textContent = (err as Error).message;
    }
  }
  return { show };
}
