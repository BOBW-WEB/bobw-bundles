// Phase 4 : export / import CSV des bundles.
import { useEffect, useRef, useState } from "react";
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

  // Zone de dépôt native Shopify (s-drop-zone) : on écoute son événement "change".
  const dropRef = useRef<HTMLElementTagNameMap["s-drop-zone"]>(null);
  const onFileRef = useRef<(file: File) => void>(() => {});
  useEffect(() => {
    const el = dropRef.current;
    if (!el) return;
    const handler = () => {
      const file = el.files?.[0];
      if (file) onFileRef.current(file);
    };
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, []);

  const onFile = async (file: File) => {
    setFileName(file.name);
    const parsed = parseCsv(await file.text());
    setParseError(parsed.error ?? "");
    setRows(parsed.rows);
  };

  onFileRef.current = onFile;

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
            incluses. Pour un produit au choix, mets plusieurs identifiants dans{" "}
            <code>produit_id</code>, séparés par <code>|</code>, et le nom du choix dans{" "}
            <code>produit</code>.
          </s-paragraph>

          <s-drop-zone
            ref={dropRef}
            label="Fichier CSV"
            accept=".csv,text/csv"
            accessibilityLabel="Déposer un fichier CSV"
          />
          {fileName && (
            <s-text color="subdued">
              {fileName} : {rows.length} ligne(s), {bundleCount} bundle(s)
            </s-text>
          )}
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
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Bundle</s-table-header>
              <s-table-header listSlot="inline">Résultat</s-table-header>
              <s-table-header>Action</s-table-header>
              <s-table-header>Détail</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {results.map((r) => (
                <s-table-row key={r.key}>
                  <s-table-cell>{r.title}</s-table-cell>
                  <s-table-cell>
                    <s-badge tone={r.ok ? "success" : "critical"}>{r.ok ? "OK" : "Erreur"}</s-badge>
                  </s-table-cell>
                  <s-table-cell>{r.action === "create" ? "Création" : "Mise à jour"}</s-table-cell>
                  <s-table-cell>
                    {r.errors.length ? (
                      <s-stack gap="small-300">
                        {r.errors.map((e) => (
                          <s-text key={e} tone="critical">
                            {e}
                          </s-text>
                        ))}
                      </s-stack>
                    ) : (
                      "—"
                    )}
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
