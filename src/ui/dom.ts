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

const UPLOAD_ICON =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4.5 14.5v3a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-3"/></svg>';

/**
 * A file picker that looks like a button, with the chosen file's name
 * beside it. The native input is kept (visually hidden) for accessibility.
 */
export function filePicker(opts: {
  label: string;
  accept: string;
  multiple?: boolean;
  /** Name to show before anything is picked, such as the file already loaded. */
  current?: string;
  onFiles: (files: File[]) => void;
}): HTMLLabelElement {
  const name = el("span", { class: "filename" }, opts.current || "No file chosen");
  const glyph = el("span", { class: "icon" });
  glyph.innerHTML = UPLOAD_ICON;
  const input = el("input", {
    type: "file",
    accept: opts.accept,
    multiple: opts.multiple,
    onchange: () => {
      const files = [...(input.files ?? [])];
      if (!files.length) return;
      name.textContent = files.length > 1 ? `${files.length} files` : files[0].name;
      name.title = files.map((f) => f.name).join(", ");
      opts.onFiles(files);
    },
  });
  if (opts.current) name.title = opts.current;
  return el("label", { class: "filepick" }, input, el("span", { class: "filebtn" }, glyph, opts.label), name);
}
