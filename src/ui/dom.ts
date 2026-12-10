type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: string };

/** Tiny DOM builder: el("div", { class: "x", onclick: fn }, "text", child). */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") {
      node.addEventListener(k.slice(2), v as EventListener);
    } else if (k === "value" || k === "checked" || k === "disabled" || k === "selected") {
      (node as unknown as Record<string, unknown>)[k] = v;
    } else {
      node.setAttribute(k, v === true ? "" : String(v));
    }
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : String(c));
  }
  return node;
}

export function options(
  values: { value: string; label: string }[],
  selected: string | undefined,
): HTMLOptionElement[] {
  return values.map((o) => el("option", { value: o.value, selected: o.value === selected }, o.label));
}

export function field(label: string, input: HTMLElement): HTMLLabelElement {
  return el("label", {}, el("span", {}, label), input);
}
