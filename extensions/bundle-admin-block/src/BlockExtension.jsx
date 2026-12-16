// BOBW BUNDLES : bloc affiché dans la fiche produit Shopify d'un pack.
// Il montre les produits du pack, leurs quantités et la part de prix de chacun.
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

export default async () => {
  render(<Extension />, document.body);
};

const euros = (cents) =>
  `${(cents / 100).toFixed(2).replace(".", ",")} €`;

async function loadBundle(productId) {
  // 1. Les variantes du pack et leur composition (metafield de l'app).
  const { data } = await shopify.query(
    `query BundleBlock($id: ID!) {
      product(id: $id) {
        variants(first: 100) {
          nodes {
            id
            title
            bundle: metafield(namespace: "$app", key: "bundle") { jsonValue }
          }
        }
      }
    }`,
    { variables: { id: productId } },
  );
  const variants = (data?.product?.variants?.nodes ?? []).filter(
    (v) => v.bundle?.jsonValue?.components?.length,
  );
  if (variants.length === 0) return null;

  // 2. Le nom des produits / variantes composants.
  const ids = [
    ...new Set(variants.flatMap((v) => v.bundle.jsonValue.components.map((c) => c.id))),
  ];
  const names = await shopify.query(
    `query BundleComponents($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on ProductVariant { id title product { title } }
      }
    }`,
    { variables: { ids } },
  );
  const byId = new Map(
    (names.data?.nodes ?? []).filter(Boolean).map((n) => [n.id, n]),
  );

  // 3. Une ligne par composant (même ordre pour toutes les variantes du pack).
  const first = variants[0].bundle.jsonValue;
  const components = first.components.map((component, index) => {
    const variantTitles = new Set();
    let missing = false;
    for (const v of variants) {
      const c = v.bundle.jsonValue.components[index];
      const node = c && byId.get(c.id);
      if (!node) missing = true;
      else if (node.title !== "Default Title") variantTitles.add(node.title);
    }
    const node = byId.get(component.id);
    return {
      title: node?.product?.title ?? "Produit supprimé",
      qty: component.qty,
      amount: component.amount,
      variants: [...variantTitles],
      missing,
    };
  });

  return { price: first.price, variantCount: variants.length, components };
}

function Extension() {
  const productId = shopify.data.selected?.[0]?.id;
  const [state, setState] = useState({ loading: true });

  useEffect(() => {
    if (!productId) return;
    loadBundle(productId)
      .then((bundle) => setState({ loading: false, bundle }))
      .catch((error) => setState({ loading: false, error: String(error) }));
  }, [productId]);

  if (state.loading) {
    return (
      <s-admin-block heading="BOBW Bundle">
        <s-spinner />
      </s-admin-block>
    );
  }

  if (state.error) {
    return (
      <s-admin-block heading="BOBW Bundle">
        <s-text tone="critical">Impossible de lire le bundle : {state.error}</s-text>
      </s-admin-block>
    );
  }

  if (!state.bundle) {
    return (
      <s-admin-block heading="BOBW Bundle">
        <s-text color="subdued">Ce produit n’est pas un bundle BOBW.</s-text>
      </s-admin-block>
    );
  }

  const { bundle } = state;
  const numericId = productId.split("/").pop();

  return (
    <s-admin-block heading="BOBW Bundle">
      <s-stack direction="block" gap="base">
        <s-text>
          Prix du pack : {euros(bundle.price)} · {bundle.variantCount} variante
          {bundle.variantCount > 1 ? "s" : ""}
        </s-text>
        <s-table>
          <s-table-header-row>
            <s-table-header>Produit</s-table-header>
            <s-table-header>Quantité</s-table-header>
            <s-table-header>Variantes incluses</s-table-header>
            <s-table-header>Part du prix</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {bundle.components.map((c, i) => (
              <s-table-row key={i}>
                <s-table-cell>
                  {c.title}
                  {c.missing ? " ⚠️" : ""}
                </s-table-cell>
                <s-table-cell>{c.qty}</s-table-cell>
                <s-table-cell>
                  {c.variants.length ? c.variants.join(", ") : "Variante unique"}
                </s-table-cell>
                <s-table-cell>{euros(c.amount)}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        <s-button href={`app:/app/bundles/product/${numericId}`}>
          Modifier dans BOBW Bundles
        </s-button>
      </s-stack>
    </s-admin-block>
  );
}
