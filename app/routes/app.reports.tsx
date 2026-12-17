// Phase 4 : rapports de ventes par bundle et par produit.
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigate, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { salesReport } from "../models/reports.server";
import { formatEuros } from "../lib/bundle-pricing";
import { Field } from "../components/Field";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const days = Math.min(60, Math.max(1, Number(new URL(request.url).searchParams.get("jours")) || 30));
  try {
    return { days, report: await salesReport(admin, session.shop, days), error: null };
  } catch (error) {
    return { days, report: null, error: (error as Error).message };
  }
};

/** Carte de chiffre clé, comme dans les statistiques Shopify. */
function Tile({ label, value }: { label: string; value: string }) {
  return (
    <s-box padding="base" background="base" border="base" borderRadius="base">
      <s-stack gap="small-200">
        <s-text color="subdued">{label}</s-text>
        <s-heading>{value}</s-heading>
      </s-stack>
    </s-box>
  );
}

export default function Reports() {
  const { days, report, error } = useLoaderData<typeof loader>();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const setDays = (v: string) => {
    const next = new URLSearchParams(params);
    next.set("jours", v);
    navigate(`?${next}`);
  };

  return (
    <s-page heading="Rapports">
      <s-link slot="breadcrumb-actions" href="/app">
        Bundles
      </s-link>

      <s-section>
        <s-stack direction="inline" gap="base" alignItems="end" justifyContent="space-between">
          <s-text color="subdued">
            Ventes des packs, détaillées par produit, telles qu’elles apparaissent dans les commandes
            (après remises).
          </s-text>
          <Field tag="s-select" label="Période" value={String(days)} onValue={setDays}>
            <s-option value="7">7 derniers jours</s-option>
            <s-option value="30">30 derniers jours</s-option>
            <s-option value="60">60 derniers jours</s-option>
          </Field>
        </s-stack>
      </s-section>

      {error && (
        <s-banner tone="critical" heading="Impossible de lire les commandes">
          {error}
        </s-banner>
      )}

      {report && (
        <>
          <s-box paddingBlock="base">
            <s-grid gridTemplateColumns="repeat(3, 1fr)" gap="base">
              <Tile label="Packs vendus" value={String(report.totals.packs)} />
              <Tile label="Chiffre d’affaires des packs" value={formatEuros(report.totals.revenueCents)} />
              <Tile label="Commandes avec un pack" value={String(report.totals.orders)} />
            </s-grid>
          </s-box>
          {report.truncated && (
            <s-banner tone="info">Beaucoup de commandes : seules les 1 000 plus récentes sont comptées.</s-banner>
          )}

          {report.bundles.length === 0 ? (
            <s-section>
              <s-text color="subdued">Aucun pack vendu sur la période.</s-text>
            </s-section>
          ) : (
            report.bundles.map((b) => (
              <s-section key={b.productId} heading={b.title}>
                <s-stack gap="base">
                  <s-stack direction="inline" justifyContent="space-between" alignItems="center">
                    <s-text color="subdued">
                      {b.packsSold} pack{b.packsSold > 1 ? "s" : ""} vendu{b.packsSold > 1 ? "s" : ""} · {b.orders}{" "}
                      commande{b.orders > 1 ? "s" : ""} · {formatEuros(b.revenueCents)}
                    </s-text>
                    {b.bundleId && <s-link href={`/app/bundles/${b.bundleId}`}>Ouvrir le bundle</s-link>}
                  </s-stack>
                  <s-table>
                    <s-table-header-row>
                      <s-table-header listSlot="primary">Produit</s-table-header>
                      <s-table-header format="numeric">Unités</s-table-header>
                      <s-table-header listSlot="secondary" format="currency">Chiffre d’affaires</s-table-header>
                    </s-table-header-row>
                    <s-table-body>
                      {b.components.map((c) => (
                        <s-table-row key={c.productId}>
                          <s-table-cell>{c.title}</s-table-cell>
                          <s-table-cell>{c.units}</s-table-cell>
                          <s-table-cell>{formatEuros(c.revenueCents)}</s-table-cell>
                        </s-table-row>
                      ))}
                    </s-table-body>
                  </s-table>
                </s-stack>
              </s-section>
            ))
          )}

          {report.products.length > 0 && (
            <s-section heading="Par produit (tous bundles confondus)">
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">Produit</s-table-header>
                  <s-table-header format="numeric">Unités vendues en pack</s-table-header>
                  <s-table-header format="numeric">Dans … bundles</s-table-header>
                  <s-table-header format="currency">Chiffre d’affaires</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {report.products.map((p) => (
                    <s-table-row key={p.productId}>
                      <s-table-cell>{p.title}</s-table-cell>
                      <s-table-cell>{p.units}</s-table-cell>
                      <s-table-cell>{p.bundles}</s-table-cell>
                      <s-table-cell>{formatEuros(p.revenueCents)}</s-table-cell>
                    </s-table-row>
                  ))}
                </s-table-body>
              </s-table>
            </s-section>
          )}
        </>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
