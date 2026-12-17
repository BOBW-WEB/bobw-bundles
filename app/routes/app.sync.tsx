// Journal de synchronisation : ce qui a changé, quand, sur quels bundles, et les alertes à traiter.
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData } from "react-router";
import { useEffect } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getSyncLog, resolveAlert, syncAll } from "../models/sync.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return getSyncLog(session.shop);
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  if (form.get("intent") === "resolve") {
    await resolveAlert(session.shop, Number(form.get("id")));
    return { intent: "resolve" };
  }
  const result = await syncAll(admin, session.shop);
  return { intent: "sync", ...result };
};

const KIND: Record<string, { label: string; tone: "info" | "success" | "warning" | "critical" | "neutral" }> = {
  rename: { label: "Renommage", tone: "info" },
  "variant-added": { label: "Variante ajoutée", tone: "success" },
  "variant-removed": { label: "Variante retirée", tone: "warning" },
  "component-archived": { label: "Produit archivé", tone: "warning" },
  "component-deleted": { label: "Produit supprimé", tone: "critical" },
  error: { label: "Erreur", tone: "critical" },
};

const fmt = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

export default function SyncPage() {
  const { logs, alerts } = useLoaderData<typeof loader>();
  const fetcher = useFetcher<{ intent: string; products?: number; changes?: number }>();
  const shopify = useAppBridge();
  const busy = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data?.intent === "sync") {
      shopify.toast.show(
        `${fetcher.data.products} produit(s) vérifié(s), ${fetcher.data.changes} bundle(s) mis à jour`,
      );
    }
  }, [fetcher.state, fetcher.data, shopify]);

  return (
    <s-page heading="Synchronisation">
      <s-link slot="breadcrumb-actions" href="/app">
        Bundles
      </s-link>
      <s-button
        slot="primary-action"
        variant="primary"
        icon="refresh"
        onClick={() => fetcher.submit({ intent: "sync" }, { method: "POST" })}
        {...(busy ? { loading: true } : {})}
      >
        Synchroniser maintenant
      </s-button>

      <s-section>
        <s-paragraph>
          L’app surveille les produits inclus dans tes bundles. Quand une variante est renommée,
          ajoutée ou supprimée, ou qu’un produit est archivé ou supprimé, les bundles concernés sont
          mis à jour tout seuls. Le lien se fait par identifiant : renommer une taille ne casse rien.
        </s-paragraph>
      </s-section>

      {alerts.length > 0 && (
        <s-section heading={`À traiter (${alerts.length})`}>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Bundle</s-table-header>
              <s-table-header listSlot="inline">Type</s-table-header>
              <s-table-header>Détail</s-table-header>
              <s-table-header listSlot="secondary">Date</s-table-header>
              <s-table-header>Action</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {alerts.map((a) => (
                <s-table-row key={a.id}>
                  <s-table-cell>
                    {a.bundleId ? <s-link href={`/app/bundles/${a.bundleId}`}>{a.bundleTitle}</s-link> : "—"}
                  </s-table-cell>
                  <s-table-cell>
                    <s-badge tone={KIND[a.kind]?.tone ?? "warning"}>{KIND[a.kind]?.label ?? a.kind}</s-badge>
                  </s-table-cell>
                  <s-table-cell>{a.message}</s-table-cell>
                  <s-table-cell>
                    <s-text color="subdued">{fmt(a.createdAt)}</s-text>
                  </s-table-cell>
                  <s-table-cell>
                    <s-button
                      variant="tertiary"
                      onClick={() => fetcher.submit({ intent: "resolve", id: String(a.id) }, { method: "POST" })}
                    >
                      Marquer comme traité
                    </s-button>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-section>
      )}

      <s-section heading="Journal">
        {logs.length === 0 ? (
          <s-text color="subdued">Rien pour l’instant.</s-text>
        ) : (
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="secondary">Date</s-table-header>
              <s-table-header listSlot="inline">Type</s-table-header>
              <s-table-header listSlot="primary">Bundle</s-table-header>
              <s-table-header>Détail</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {logs.map((l) => (
                <s-table-row key={l.id}>
                  <s-table-cell>
                    <s-text color="subdued">{fmt(l.createdAt)}</s-text>
                  </s-table-cell>
                  <s-table-cell>
                    <s-badge tone={KIND[l.kind]?.tone ?? "neutral"}>{KIND[l.kind]?.label ?? l.kind}</s-badge>
                  </s-table-cell>
                  <s-table-cell>{l.bundleTitle ?? "—"}</s-table-cell>
                  <s-table-cell>{l.message}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        )}
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
