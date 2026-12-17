// Phase 4 : export / import CSV des bundles.
import { useEffect, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { exportBundles, importBundles, type ImportResult } from "../models/csv.server";
import { parseCsv, toCsv, type CsvRow } from "../lib/csv";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return null;
};

type Body = { intent: "export" } | { intent: "check" | "import"; rows: CsvRow[] };

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const body = (await request.json()) as Body;
  if (body.intent === "export") {
    return { intent: "export", rows: await exportBundles(admin, session.shop), results: [] };
  }
  const results = await importBundles(admin, session.shop, body.rows, body.intent === "check");
  return { intent: body.intent, rows: [], results };
};

type Result = { intent: string; rows: CsvRow[]; results: ImportResult[] };

function download(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function ImportExport() {
  const shopify = useAppBridge();
  const exporter = useFetcher<Result>();
  const importer = useFetcher<Result>();
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<CsvRow[]>([]);
  const [parseError, setParseError] = useState("");

  // Téléchargement de l'export
  useEffect(() => {
    if (exporter.state !== "idle" || exporter.data?.intent !== "export") return;
    const date = new Date().toISOString().slice(0, 10);
    download(`bundles-${date}.csv`, toCsv(exporter.data.rows));
    shopify.toast.show(`${new Set(exporter.data.rows.map((r) => r.bundle_id)).size} bundle(s) exporté(s)`);
  }, [exporter.state, exporter.data, shopify]);

  useEffect(() => {
    if (importer.state === "idle" && importer.data?.intent === "import") {
      const ok = importer.data.results.filter((r) => r.ok).length;
      shopify.toast.show(`${ok} bundle(s) importé(s)`, { isError: ok === 0 });
    }
  }, [importer.state, importer.data, shopify]);

  const onFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const parsed = parseCsv(await file.text());
    setParseError(parsed.error ?? "");
    setRows(parsed.rows);
  };

  const submit = (intent: "check" | "import") =>
    importer.submit({ intent, rows } as unknown as Record<string, never>, {
      method: "POST",
      encType: "application/json",
    });

  const results = importer.data?.results ?? [];
  const checked = importer.data?.intent === "check";
  const bundleCount = new Set(rows.map((r) => r.bundle_id || r.titre_pack.toLowerCase())).size;
  const busy = importer.state !== "idle";

  return (
    <s-page heading="Import / export CSV">
      <s-link slot="breadcrumb-actions" href="/app">
        Bundles
      </s-link>

      <s-section heading="Exporter">
        <s-stack gap="base">
          <s-paragraph>
            Télécharge tous tes bundles dans un fichier CSV (une ligne par produit du bundle). Il
            s’ouvre dans Excel ou Google Sheets : tu peux le modifier puis le réimporter ici.
          </s-paragraph>
          <s-stack direction="inline">
            <s-button
              icon="export"
              onClick={() =>
                exporter.submit({ intent: "export" } as unknown as Record<string, never>, {
                  method: "POST",
                  encType: "application/json",
                })
              }
              {...(exporter.state !== "idle" ? { loading: true } : {})}
            >
              Télécharger le CSV
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="Importer">
        <s-stack gap="base">
          <s-paragraph>
            Le plus simple : pars d’un export. Pour <strong>modifier</strong> un bundle, garde sa
            colonne <code>bundle_id</code>. Pour en <strong>créer</strong> un, laisse{" "}
            <code>bundle_id</code> vide : les lignes avec le même <code>titre_pack</code> forment un
            bundle. Si <code>variantes_ids</code> est vide, toutes les variantes du produit sont
            incluses.
          </s-paragraph>

          <label
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 6,
              padding: 24,
              border: "2px dashed #C9CCCF",
              borderRadius: 12,
              cursor: "pointer",
              background: "#FAFAFA",
            }}
          >
            <span style={{ fontWeight: 600 }}>{fileName || "Choisir un fichier CSV"}</span>
            <span style={{ color: "#616161", fontSize: 12 }}>
              {rows.length ? `${rows.length} ligne(s), ${bundleCount} bundle(s)` : "Clique pour parcourir"}
            </span>
            <input type="file" accept=".csv,text/csv" onChange={onFile} style={{ display: "none" }} />
          </label>
          {parseError && <s-banner tone="critical">{parseError}</s-banner>}

          <s-stack direction="inline" gap="base">
            <s-button onClick={() => submit("check")} {...(!rows.length || busy ? { disabled: true } : {})}>
              1. Vérifier le fichier
            </s-button>
            <s-button
              variant="primary"
              onClick={() => submit("import")}
              {...(!rows.length || busy || !checked || results.some((r) => !r.ok) ? { disabled: true } : {})}
              {...(busy ? { loading: true } : {})}
            >
              2. Importer
            </s-button>
          </s-stack>
          <s-text color="subdued">
            L’import n’est possible qu’après une vérification sans erreur. Les bundles modifiés
            peuvent être remis comme avant avec « Annuler la dernière action » sur la liste.
          </s-text>
        </s-stack>
      </s-section>

      {results.length > 0 && (
        <s-section heading={checked ? "Résultat de la vérification" : "Résultat de l’import"}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {results.map((r, i) => (
              <div
                key={r.key}
                style={{
                  display: "flex",
                  gap: 12,
                  alignItems: "flex-start",
                  padding: "8px 0",
                  borderTop: i === 0 ? "none" : "1px solid #EBEBEB",
                }}
              >
                <s-badge tone={r.ok ? "success" : "critical"}>{r.ok ? "OK" : "Erreur"}</s-badge>
                <s-badge>{r.action === "create" ? "Création" : "Mise à jour"}</s-badge>
                <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 2 }}>
                  <span style={{ fontWeight: 600 }}>{r.title}</span>
                  {r.errors.map((e) => (
                    <span key={e} style={{ color: "#C9372C" }}>
                      {e}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
