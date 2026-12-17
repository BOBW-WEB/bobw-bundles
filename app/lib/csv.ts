// Lecture / écriture CSV (séparateur « ; » pour Excel en français).

export const CSV_COLUMNS = [
  "bundle_id",
  "titre_pack",
  "statut",
  "prix_pack",
  "prix_barre",
  "mode_repartition",
  "sku",
  "tags",
  "nouvelles_variantes",
  "produit_id",
  "produit",
  "quantite",
  "variantes_ids",
  "variantes",
  "part",
] as const;

export type CsvRow = Record<(typeof CSV_COLUMNS)[number], string>;

function escape(value: string, sep: string) {
  if (value.includes(sep) || value.includes('"') || value.includes("\n")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function toCsv(rows: CsvRow[], sep = ";"): string {
  const lines = [CSV_COLUMNS.join(sep)];
  for (const row of rows) lines.push(CSV_COLUMNS.map((c) => escape(row[c] ?? "", sep)).join(sep));
  // BOM : Excel lit correctement les accents.
  return "\uFEFF" + lines.join("\r\n");
}

/** Lit un CSV (« ; » ou « , » détecté automatiquement). */
export function parseCsv(text: string): { rows: CsvRow[]; error?: string } {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";

  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || record.length) {
    record.push(field);
    records.push(record);
  }

  const [header, ...body] = records.filter((r) => r.some((v) => v.trim() !== ""));
  if (!header) return { rows: [], error: "Le fichier est vide." };
  const names = header.map((h) => h.trim().toLowerCase());
  const missing = ["titre_pack", "prix_pack", "produit_id", "quantite"].filter((c) => !names.includes(c));
  if (missing.length) return { rows: [], error: `Colonnes manquantes : ${missing.join(", ")}.` };

  const rows = body.map((r) => {
    const row = {} as CsvRow;
    CSV_COLUMNS.forEach((c) => {
      const i = names.indexOf(c);
      row[c] = i >= 0 ? (r[i] ?? "").trim() : "";
    });
    return row;
  });
  return { rows };
}
