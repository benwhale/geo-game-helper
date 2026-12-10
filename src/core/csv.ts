/**
 * Minimal RFC 4180 CSV parser that streams rows as objects keyed by header.
 * Handles quoted fields, escaped quotes, CRLF and a UTF-8 BOM.
 */
export function parseCsv(text: string, onRow: (row: Record<string, string>) => void): void {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let header: string[] | null = null;
  let field = "";
  let row: string[] = [];
  let inQuotes = false;
  const n = text.length;

  const endRow = () => {
    row.push(field);
    field = "";
    if (header === null) {
      header = row.map((h) => h.trim());
    } else if (!(row.length === 1 && row[0] === "")) {
      const obj: Record<string, string> = {};
      for (let k = 0; k < header.length; k++) obj[header[k]] = (row[k] ?? "").trim();
      onRow(obj);
    }
    row = [];
  };

  for (let i = 0; i < n; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
      continue;
    }
    if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") endRow();
    else if (c === "\r") {
      if (text[i + 1] === "\n") i++;
      endRow();
    } else field += c;
  }
  if (field !== "" || row.length > 0) endRow();
}

export function parseCsvAll(text: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  parseCsv(text, (r) => rows.push(r));
  return rows;
}
