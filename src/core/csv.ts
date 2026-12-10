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

/**
 * Streaming CSV reader for big files. Text is pushed in chunks; each record
 * is passed to onRow as an array of fields (the first record is the
 * header, given to onHeader). Unquoted lines take a fast split path.
 */
export class CsvStream {
  private buf = "";
  private header: string[] | null = null;
  private first = true;

  constructor(
    private readonly onHeader: (cols: string[]) => void,
    private readonly onRow: (fields: string[]) => void,
  ) {}

  push(text: string): void {
    if (this.first && text.length) {
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      this.first = false;
    }
    const s = this.buf ? this.buf + text : text;
    let start = 0;
    let quoted = false; // inside a quoted field spanning lines
    let i = 0;
    // Next quote at or after i (-1 for none). Kept between lines: searching
    // afresh per line is quadratic when a chunk has no quotes at all.
    let q = s.indexOf('"');
    for (;;) {
      const nl = s.indexOf("\n", i);
      if (nl < 0) break;
      // Count quotes in this piece to see if the newline is inside a field.
      while (q >= 0 && q < nl) {
        quoted = !quoted;
        q = s.indexOf('"', q + 1);
      }
      i = nl + 1;
      if (quoted) continue;
      this.line(s, start, nl);
      start = i;
    }
    this.buf = s.slice(start);
  }

  end(): void {
    if (this.buf.length) this.line(this.buf, 0, this.buf.length);
    this.buf = "";
  }

  private line(s: string, a: number, b: number): void {
    if (b > a && s.charCodeAt(b - 1) === 13) b--;
    if (b <= a) return;
    const text = s.slice(a, b);
    const fields = text.indexOf('"') < 0 ? text.split(",") : splitQuoted(text);
    if (this.header === null) {
      this.header = fields.map((h) => h.trim());
      this.onHeader(this.header);
    } else this.onRow(fields);
  }
}

function splitQuoted(line: string): string[] {
  const out: string[] = [];
  const n = line.length;
  let i = 0;
  for (;;) {
    if (line.charCodeAt(i) === 34) {
      // Quoted field: find the closing quote, unescaping doubled quotes.
      let val = "";
      let j = i + 1;
      for (;;) {
        const q = line.indexOf('"', j);
        if (q < 0) {
          val += line.slice(j);
          i = n;
          break;
        }
        val += line.slice(j, q);
        if (line.charCodeAt(q + 1) === 34) {
          val += '"';
          j = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      // Anything between the closing quote and the comma is kept.
      const c = line.indexOf(",", i);
      if (c < 0) {
        out.push(val + line.slice(i));
        return out;
      }
      out.push(val + line.slice(i, c));
      i = c + 1;
    } else {
      const c = line.indexOf(",", i);
      if (c < 0) {
        out.push(line.slice(i));
        return out;
      }
      out.push(line.slice(i, c));
      i = c + 1;
    }
  }
}
