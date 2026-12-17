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

  // Pas un bundle (ou chargement) : on renvoie null, Shopify replie le bloc (aucun message).
  if (state.loading || !state.bundle) {
    if (state.error) {
      return (
        <s-admin-block heading="BOBW Bundle">
          <s-text tone="critical">Impossible de lire le bundle.</s-text>
        </s-admin-block>
      );
    }
    return null;
  }

  const { bundle } = state;
  const numericId = productId.split("/").pop();
  const saving = bundle.normal > bundle.price ? bundle.normal - bundle.price : 0;

  // Version compacte : une ligne par produit + une ligne de résumé.
  return (
    <s-admin-block heading="BOBW Bundle">
      <s-stack direction="block" gap="small-200">
        {bundle.components.map((c, i) => (
          <s-stack key={i} direction="inline" justifyContent="space-between" gap="base">
            <s-text>
              {c.qty > 1 ? `${c.qty} × ` : ""}
              {c.title}
              {c.missing ? " (supprimé)" : ""}
            </s-text>
            <s-text color="subdued">{euros(c.amount)}</s-text>
          </s-stack>
        ))}
        <s-divider />
        <s-stack direction="inline" justifyContent="space-between" gap="base">
          <s-text type="strong">
            Pack{saving > 0 ? ` (−${Math.round((saving / bundle.normal) * 100)} %)` : ""}
          </s-text>
          <s-text type="strong">{euros(bundle.price)}</s-text>
        </s-stack>
        <s-link href={`app:/app/bundles/product/${numericId}`}>Modifier le bundle</s-link>
      </s-stack>
    </s-admin-block>
  );
}
