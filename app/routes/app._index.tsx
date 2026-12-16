// Liste des bundles.
import { useMemo, useState } from "react";
import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { ensureCartTransform, listBundles } from "../models/bundle.server";
import { Field } from "../components/Field";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [bundles, cartTransform] = await Promise.all([
    listBundles(admin, session.shop),
    ensureCartTransform(admin),
  ]);
  return { bundles, cartTransform };
};

const STATUS_LABEL: Record<string, { label: string; tone: "success" | "neutral" | "warning" | "critical" }> = {
  ACTIVE: { label: "Actif", tone: "success" },
  DRAFT: { label: "Brouillon", tone: "neutral" },
  ARCHIVED: { label: "Archivé", tone: "warning" },
  UNLISTED: { label: "Non listé", tone: "neutral" },
};

const MODE_LABEL: Record<string, string> = {
  eur: "Manuel €",
  percent: "Manuel %",
  auto: "Auto",
};

export default function BundleList() {
  const { bundles, cartTransform } = useLoaderData<typeof loader>();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bundles.filter((b) => {
      if (status !== "all" && b.status !== status) return false;
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.components.some((c) => c.title.toLowerCase().includes(q))
      );
    });
  }, [bundles, search, status]);

  return (
    <s-page heading="Bundles">
      <s-button slot="primary-action" variant="primary" href="/app/bundles/new">
        Créer un bundle
      </s-button>

      {!cartTransform.active && (
        <s-banner tone="warning" heading="Répartition du prix au panier pas encore active">
          <s-paragraph>
            La fonction « bundle-price-split » n’est pas encore activée sur la boutique. Lance
            l’app avec « shopify app dev » puis recharge cette page. Détail : {cartTransform.error}
          </s-paragraph>
        </s-banner>
      )}

      {bundles.length === 0 ? (
        <s-section>
          <s-stack gap="base" alignItems="center">
            <s-heading>Aucun bundle pour l’instant</s-heading>
            <s-paragraph>
              Un bundle regroupe des produits existants dans un produit « pack », avec la
              répartition du prix que tu choisis pour chaque produit.
            </s-paragraph>
            <s-button variant="primary" href="/app/bundles/new">
              Créer mon premier bundle
            </s-button>
          </s-stack>
        </s-section>
      ) : (
        <s-section padding="none">
          <s-table>
            <s-grid slot="filters" gridTemplateColumns="2fr 1fr" gap="small-200">
              <Field
                tag="s-text-field"
                label="Rechercher"
                labelAccessibilityVisibility="exclusive"
                placeholder="Rechercher un bundle ou un produit contenu"
                value={search}
                onValue={setSearch}
              />
              <Field
                tag="s-select"
                label="Statut"
                labelAccessibilityVisibility="exclusive"
                value={status}
                onValue={setStatus}
              >
                <s-option value="all">Tous les statuts</s-option>
                <s-option value="ACTIVE">Actif</s-option>
                <s-option value="DRAFT">Brouillon</s-option>
                <s-option value="ARCHIVED">Archivé</s-option>
              </Field>
            </s-grid>
            <s-table-header-row>
              <s-table-header listSlot="primary">Bundle</s-table-header>
              <s-table-header>Produits inclus</s-table-header>
              <s-table-header format="currency">Prix</s-table-header>
              <s-table-header>Répartition</s-table-header>
              <s-table-header>Variantes</s-table-header>
              <s-table-header listSlot="secondary">Statut</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {filtered.map((b) => {
                const st = STATUS_LABEL[b.status] ?? { label: b.status, tone: "critical" as const };
                return (
                  <s-table-row key={b.id} clickDelegate={`bundle-link-${b.id}`}>
                    <s-table-cell>
                      <s-stack direction="inline" gap="small" alignItems="center">
                        <s-thumbnail
                          src={b.imageUrl ?? undefined}
                          alt={b.title}
                          size="small-200"
                        />
                        <s-link id={`bundle-link-${b.id}`} href={`/app/bundles/${b.id}`}>
                          {b.title}
                        </s-link>
                      </s-stack>
                    </s-table-cell>
                    <s-table-cell>
                      {b.components
                        .map((c) => `${c.quantity > 1 ? `${c.quantity} × ` : ""}${c.title} (${c.amount} €)`)
                        .join(", ")}
                    </s-table-cell>
                    <s-table-cell>
                      {b.price} €{b.compareAtPrice ? ` (barré ${b.compareAtPrice} €)` : ""}
                    </s-table-cell>
                    <s-table-cell>{MODE_LABEL[b.priceMode] ?? b.priceMode}</s-table-cell>
                    <s-table-cell>{b.variantCount}</s-table-cell>
                    <s-table-cell>
                      {b.productMissing ? (
                        <s-badge tone="critical">Produit supprimé</s-badge>
                      ) : (
                        <s-badge tone={st.tone}>{st.label}</s-badge>
                      )}
                    </s-table-cell>
                  </s-table-row>
                );
              })}
            </s-table-body>
          </s-table>
          {filtered.length === 0 && (
            <s-box padding="base">
              <s-text color="subdued">Aucun bundle ne correspond à la recherche.</s-text>
            </s-box>
          )}
        </s-section>
      )}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
