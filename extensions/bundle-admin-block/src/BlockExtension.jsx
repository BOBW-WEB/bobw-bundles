// BOBW BUNDLES : bloc affiché dans la fiche produit Shopify d'un pack.
// Il montre les produits du pack, leurs quantités, la part de prix de chacun et l'économie.
import "@shopify/ui-extensions/preact";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

export default async () => {
  render(<Extension />, document.body);
};

const euros = (cents) =>
  `${(cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

async function loadBundle(productId) {
  // 1. Les variantes du pack et leur composition (metafield de l'app).
  const { data } = await shopify.query(
    `query BundleBlock($id: ID!) {
      product(id: $id) {
        variants(first: 100) {
          nodes {
            id
            title
            price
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

  // 2. Nom, image et prix normal des produits composants.
  const ids = [
    ...new Set(variants.flatMap((v) => v.bundle.jsonValue.components.map((c) => c.id))),
  ];
  const names = await shopify.query(
    `query BundleComponents($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on ProductVariant {
          id
          title
          price
          product {
            title
            featuredMedia { preview { image { url(transform: { maxWidth: 120 }) } } }
          }
        }
      }
    }`,
    { variables: { ids } },
  );
  const byId = new Map((names.data?.nodes ?? []).filter(Boolean).map((n) => [n.id, n]));

  // 3. Une ligne par composant (même ordre pour toutes les variantes du pack).
  const first = variants[0].bundle.jsonValue;
  const packPrice = Math.round(Number(variants[0].price) * 100) || first.price;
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
    // Part au prix actuel du pack (comme au panier).
    const amount = Math.round((packPrice * component.amount) / first.price);
    return {
      title: node?.product?.title ?? "Produit supprimé",
      image: node?.product?.featuredMedia?.preview?.image?.url,
      qty: component.qty,
      amount,
      share: packPrice > 0 ? Math.round((amount / packPrice) * 100) : 0,
      normal: node ? Math.round(Number(node.price) * 100) * component.qty : 0,
      variants: [...variantTitles],
      missing,
    };
  });
  const normal = components.reduce((sum, c) => sum + c.normal, 0);

  return { price: packPrice, normal, variantCount: variants.length, components };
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
        <s-banner tone="critical">Impossible de lire le bundle : {state.error}</s-banner>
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
  const saving = bundle.normal > bundle.price ? bundle.normal - bundle.price : 0;

  return (
    <s-admin-block heading="BOBW Bundle">
      <s-stack direction="block" gap="base">
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-badge tone="info">
            {bundle.components.length} produit{bundle.components.length > 1 ? "s" : ""}
          </s-badge>
          <s-badge>
            {bundle.variantCount} variante{bundle.variantCount > 1 ? "s" : ""}
          </s-badge>
          {saving > 0 && (
            <s-badge tone="success">
              Économie {euros(saving)} (−{Math.round((saving / bundle.normal) * 100)} %)
            </s-badge>
          )}
        </s-stack>

        {bundle.components.map((c, i) => (
          <s-box key={i} padding="small" border="base" borderRadius="base">
            <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
              <s-stack direction="inline" gap="base" alignItems="center">
                <s-thumbnail src={c.image} alt={c.title} size="small" />
                <s-stack direction="block" gap="small-300">
                  <s-text type="strong">
                    {c.qty} × {c.title}
                    {c.missing ? " ⚠️" : ""}
                  </s-text>
                  <s-text color="subdued">
                    {c.variants.length ? c.variants.join(", ") : "Variante unique"}
                  </s-text>
                </s-stack>
              </s-stack>
              <s-stack direction="block" gap="small-300" alignItems="end">
                <s-text type="strong">{euros(c.amount)}</s-text>
                <s-text color="subdued">
                  {c.qty > 1 ? `${euros(c.amount / c.qty)} / unité · ` : ""}
                  {c.share} %
                </s-text>
              </s-stack>
            </s-stack>
          </s-box>
        ))}

        <s-divider />
        <s-stack direction="inline" justifyContent="space-between" alignItems="center">
          <s-text type="strong">Prix du pack : {euros(bundle.price)}</s-text>
          {bundle.normal > 0 && (
            <s-text color="subdued">Prix normal : {euros(bundle.normal)}</s-text>
          )}
        </s-stack>
        <s-button href={`app:/app/bundles/product/${numericId}`}>
          Modifier dans BOBW Bundles
        </s-button>
      </s-stack>
    </s-admin-block>
  );
}
