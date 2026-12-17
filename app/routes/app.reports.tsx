// Phase 4 : rapports de ventes par bundle et par produit.
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData, useNavigate, useSearchParams } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { salesReport } from "../models/reports.server";
import { formatEuros } from "../lib/bundle-pricing";
import { Field } from "../components/Field";
import { ShareBar, ShareDot } from "../components/ShareBar";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const days = Math.min(60, Math.max(1, Number(new URL(request.url).searchParams.get("jours")) || 30));
  try {
    return { days, report: await salesReport(admin, session.shop, days), error: null };
  } catch (error) {
    return { days, report: null, error: (error as Error).message };
  }
};

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div
      style={{
        background: "#fff",
        borderRadius: 12,
        padding: "14px 16px",
        boxShadow: "0 1px 0 rgba(26,26,26,0.07), inset 0 0 0 1px rgba(26,26,26,0.08)",
      }}
    >
      <div style={{ color: "#616161", fontSize: 12, marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 650, lineHeight: "28px" }}>{value}</div>
    </div>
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
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, margin: "16px 0" }}>
            <Tile label="Packs vendus" value={String(report.totals.packs)} />
            <Tile label="Chiffre d’affaires des packs" value={formatEuros(report.totals.revenueCents)} />
            <Tile label="Commandes avec un pack" value={String(report.totals.orders)} />
          </div>
          {report.truncated && (
            <s-banner tone="info">Beaucoup de commandes : seules les 1 000 plus récentes sont comptées.</s-banner>
          )}

          {report.bundles.length === 0 ? (
            <s-section>
              <s-text color="subdued">Aucun pack vendu sur la période.</s-text>
            </s-section>
          ) : (
            <s-section heading="Par bundle">
              <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                {report.bundles.map((b) => (
                  <div key={b.productId} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
                      {b.bundleId ? (
                        <s-link href={`/app/bundles/${b.bundleId}`}>
                          <span style={{ fontWeight: 600 }}>{b.title}</span>
                        </s-link>
                      ) : (
                        <span style={{ fontWeight: 600 }}>{b.title}</span>
                      )}
                      <span>
                        <strong>{formatEuros(b.revenueCents)}</strong>
                        <span style={{ color: "#616161" }}>
                          {" "}
                          · {b.packsSold} pack{b.packsSold > 1 ? "s" : ""} · {b.orders} commande
                          {b.orders > 1 ? "s" : ""}
                        </span>
                      </span>
                    </div>
                    <ShareBar height={8} parts={b.components.map((c) => ({ label: c.title, cents: c.revenueCents }))} />
                    {b.components.map((c, i) => (
                      <div key={c.productId} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <ShareDot index={i} />
                        <span style={{ flex: 1 }}>{c.title}</span>
                        <span style={{ color: "#616161", width: 90, textAlign: "right" }}>{c.units} unité(s)</span>
                        <span style={{ width: 110, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          {formatEuros(c.revenueCents)}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </s-section>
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
