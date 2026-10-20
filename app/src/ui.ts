// A small helper for building the page's HTML, and showing values.

import type { Value } from "./engine.ts";

type Child = Node | string | number | null | undefined | false | Child[];

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, unknown> = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = String(v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v as EventListener);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  const add = (kid: Child) => {
    if (Array.isArray(kid)) kid.forEach(add);
    else if (kid !== null && kid !== undefined && kid !== false) node.append(typeof kid === "object" ? kid : String(kid));
  };
  kids.forEach(add);
  return node;
}

// A value as the person reads it: a file shows its name.
export function shown(v: Value | unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object" && typeof (v as { file?: unknown }).file === "string") return `${(v as { file: string }).file} (file)`;
  return String(v);
}

// A value as the notebook writes it, JSON-like: "lunch", 12, receipt.pdf.
export function written(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "object" && v !== null && typeof (v as { file?: unknown }).file === "string") return (v as { file: string }).file;
  if (typeof v === "object" && v !== null) return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${written(x)}`).join(", ")} }`;
  return String(v);
}
