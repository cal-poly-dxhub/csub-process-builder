// The sign-in screen: email and password; a new password the first time (the invitation's is
// temporary); a code by email for a forgotten one. Resolves once someone is signed in.

import type { Auth, Me } from "./auth.ts";
import { el } from "./ui.ts";

export function mountGate(root: HTMLElement, auth: Auth): Promise<Me> {
  return new Promise((done) => {
    const note = el("p", { class: "gate-note", role: "alert" });
    const say = (text: string, bad = false) => {
      note.textContent = text;
      note.classList.toggle("err", bad);
    };
    const field = (label: string, input: HTMLInputElement) => el("label", { class: "gate-field" }, el("span", {}, label), input);
    const busy = (form: HTMLFormElement, on: boolean) => form.querySelectorAll("button, input:not(.gate-step[hidden] input)").forEach((x) => ((x as HTMLButtonElement).disabled = on));

    const finish = async () => {
      const me = await auth.me();
      if (me) done(me);
      else say("Signed in, but the session didn't stick. Try again.", true);
    };

    // Sign in.
    const email = el("input", { type: "email", required: true, autocomplete: "username", autofocus: true });
    const password = el("input", { type: "password", required: true, autocomplete: "current-password" });
    const signIn = el(
      "form",
      { class: "gate-form" },
      el("h1", {}, "Sign in"),
      field("Email", email),
      field("Password", password),
      el("button", { type: "submit", class: "primary" }, "Sign in"),
      el("button", { type: "button", class: "gate-link", onclick: () => show(forgot) }, "Forgot your password?"),
    );
    signIn.addEventListener("submit", async (e) => {
      e.preventDefault();
      say("");
      busy(signIn, true);
      try {
        const result = await auth.signIn(email.value, password.value);
        if (result.kind === "ok") await finish();
        else {
          complete = result.complete;
          show(newPassword);
        }
      } catch (err) {
        say((err as Error).message, true);
      }
      busy(signIn, false);
    });

    // A new password, on first sign-in.
    let complete: ((password: string) => Promise<void>) | null = null;
    const next = el("input", { type: "password", required: true, autocomplete: "new-password", minlength: 12 });
    const again = el("input", { type: "password", required: true, autocomplete: "new-password" });
    const newPassword = el(
      "form",
      { class: "gate-form" },
      el("h1", {}, "Choose your password"),
      el("p", { class: "gate-lead" }, "The one in your invitation was temporary. Pick your own: 12 characters or more, with upper and lower case, a number and a symbol."),
      field("New password", next),
      field("Again", again),
      el("button", { type: "submit", class: "primary" }, "Save and sign in"),
    );
    newPassword.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (next.value !== again.value) return say("The two passwords don't match.", true);
      say("");
      busy(newPassword, true);
      try {
        await complete!(next.value);
        await finish();
      } catch (err) {
        say((err as Error).message, true);
      }
      busy(newPassword, false);
    });

    // Forgot: a code by email, then a new password.
    const forgotEmail = el("input", { type: "email", required: true, autocomplete: "username" });
    // Disabled until the code is on its way: a hidden required field would stop the form sending.
    const code = el("input", { type: "text", required: true, disabled: true, inputmode: "numeric", autocomplete: "one-time-code" });
    const reset = el("input", { type: "password", required: true, disabled: true, autocomplete: "new-password", minlength: 12 });
    const codeStep = el("div", { class: "gate-step", hidden: true }, field("The code from the email", code), field("New password", reset));
    const forgot = el(
      "form",
      { class: "gate-form" },
      el("h1", {}, "Reset your password"),
      el("p", { class: "gate-lead" }, "Enter your email and we'll send a code."),
      field("Email", forgotEmail),
      codeStep,
      el("button", { type: "submit", class: "primary" }, "Send the code"),
      el("button", { type: "button", class: "gate-link", onclick: () => show(signIn) }, "Back to sign in"),
    );
    forgot.addEventListener("submit", async (e) => {
      e.preventDefault();
      say("");
      busy(forgot, true);
      try {
        if (codeStep.hidden) {
          await auth.forgot(forgotEmail.value);
          codeStep.hidden = false;
          code.disabled = reset.disabled = false;
          forgot.querySelector<HTMLButtonElement>("button.primary")!.textContent = "Save the new password";
          say("If that email has a sign-in, a code is on its way.");
          code.focus();
        } else {
          await auth.confirmForgot(forgotEmail.value, code.value, reset.value);
          say("Password saved. Sign in with it.");
          email.value = forgotEmail.value;
          show(signIn);
        }
      } catch (err) {
        say((err as Error).message, true);
      }
      busy(forgot, false);
    });

    const box = el("div", { class: "gate-box" });
    const show = (form: HTMLFormElement) => {
      box.replaceChildren(form, note);
      form.querySelector<HTMLInputElement>("input:not([disabled])")?.focus();
    };
    root.replaceChildren(el("div", { class: "gate" }, box));
    show(signIn);
  });
}
