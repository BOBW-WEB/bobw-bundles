// Logique serveur des bundles : enregistrement dans Shopify + base de données.
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { refreshPackInventory } from "./inventory.server";
import {
  buildPackVariants,
  centsToString,
  computeAllocation,
  componentProductIds,
  normalPriceCents,
  productIdsKey,
  rescaleComponents,
  splitByWeights,
  splitKeepingLocked,
  toCents,
  toNumber,
  type BundleMetafield,
  type ComponentInput,
  type ComponentVariant,
  type PriceMode,
} from "../lib/bundle-pricing";

type Admin = AdminApiContext;

/** Handle de la fonction Cart Transform (dossier extensions/bundle-price-split). */
export const CART_TRANSFORM_HANDLE = "bundle-price-split";
export const METAFIELD_NAMESPACE = "$app";
export const METAFIELD_KEY = "bundle";
/** Metafield produit visible dans la fiche produit (déclaré dans shopify.app.toml). */
export const COMPOSITION_KEY = "bundle_composition";

/** Texte lisible de la composition, ex. « 2 × T-shirt (S, M) : 30,00 € ». */
function compositionText(components: { productTitle: string; quantity: number; variants: ComponentVariant[] }[], amounts: number[]) {
  const euros = (cents: number) => `${centsToString(cents).replace(".", ",")} €`;
  return components
    .map((c, i) => {
      const variants = c.variants.map((v) => v.title).filter((t) => t !== "Default Title");
      const total = amounts.reduce((sum, a) => sum + a, 0);
      const pct = total > 0 ? Math.round((amounts[i] / total) * 100) : 0;
      return `${c.quantity} × ${c.productTitle}${variants.length ? ` (${variants.join(", ")})` : ""} : ${euros(amounts[i])} (${pct} %)`;
    })
    .join("\n");
}

/** Image principale de chaque produit (pour l'affichage). */
export async function fetchProductImages(admin: Admin, productIds: string[]) {
  const ids = [...new Set(productIds)];
  const images = new Map<string, string | null>();
  for (let i = 0; i < ids.length; i += 250) {
    const data = await gql<{
      nodes: ({ id: string; featuredMedia: { preview: { image: { url: string } | null } | null } | null } | null)[];
    }>(
      admin,
      `#graphql
      query ProductImages($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on Product {
            id
            featuredMedia { preview { image { url(transform: { maxWidth: 160 }) } } }
          }
        }
      }`,
      { ids: ids.slice(i, i + 250) },
    );
    for (const n of data.nodes) {
      if (n && "id" in n) images.set(n.id, n.featuredMedia?.preview?.image?.url ?? null);
    }
  }
  return images;
}

async function writeComposition(admin: Admin, productId: string, text: string) {
  await gql(
    admin,
    `#graphql
    mutation SetBundleComposition($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) { userErrors { message } }
    }`,
    {
      metafields: [
        {
          ownerId: productId,
          namespace: METAFIELD_NAMESPACE,
          key: COMPOSITION_KEY,
          type: "multi_line_text_field",
          value: text,
        },
      ],
    },
  );
}

export type BundleFormData = {
  title: string;
  descriptionHtml: string;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED";
  tags: string; // séparés par des virgules
  sku: string;
  price: string; // "49.90"
  compareAtPrice: string; // "" si vide
  priceMode: PriceMode;
  components: ComponentInput[];
  /** Ajouter automatiquement les nouvelles variantes (nouvelle taille…). Par défaut : oui. */
  includeNewVariants?: boolean;
};

export type SaveOptions = {
  /** Regroupe plusieurs modifications faites en une fois (action groupée). */
  groupId?: string;
  /** Libellé affiché dans l'historique. */
  label?: string;
  /** Ne pas écrire dans l'historique (utilisé par « Annuler »). */
  skipHistory?: boolean;
};

export type SaveResult =
  | { ok: true; bundleId: number }
  | { ok: false; errors: string[] };

async function gql<T = unknown>(admin: Admin, query: string, variables?: Record<string, unknown>) {
  const response = await admin.graphql(query, { variables });
  const json = (await response.json()) as { data?: T; errors?: unknown };
  if (json.errors) {
    throw new Error(`Erreur GraphQL : ${JSON.stringify(json.errors)}`);
  }
  return json.data as T;
}

/** Vérifie le formulaire et renvoie la liste des erreurs (vide si tout va bien). */
export function validateBundle(data: BundleFormData) {
  const errors: string[] = [];
  if (!data.title.trim()) errors.push("Le titre du pack est obligatoire.");

  const priceCents = toCents(data.price);
  if (!Number.isFinite(priceCents) || priceCents <= 0) {
    errors.push("Le prix du pack doit être un nombre supérieur à 0.");
  }
  const compareAtCents = data.compareAtPrice.trim() ? toCents(data.compareAtPrice) : null;
  if (compareAtCents !== null && !Number.isFinite(compareAtCents)) {
    errors.push("Le prix barré est invalide.");
  }

  if (data.components.length === 0) errors.push("Ajoute au moins un produit au bundle.");
  if (data.components.length > 30) errors.push("30 produits maximum par bundle.");
  for (const c of data.components) {
    if (!Number.isInteger(c.quantity) || c.quantity < 1) {
      errors.push(`Quantité invalide pour « ${c.productTitle} ».`);
    }
    if (c.variants.length === 0) {
      errors.push(`Choisis au moins une variante pour « ${c.productTitle} ».`);
    }
    if (c.choice) {
      if (!c.productTitle.trim()) errors.push("Donne un nom au choix (ex. « Vinyle au choix »).");
      const titles = c.variants.map((v) => v.title.trim().toLowerCase());
      if (new Set(titles).size !== titles.length) {
        errors.push(`Deux possibilités de « ${c.productTitle} » ont le même nom : renomme un des produits.`);
      }
    }
  }

  const allocation = computeAllocation(data.priceMode, priceCents, data.components);
  if (!allocation.ok && allocation.error) errors.push(allocation.error);

  const pack = buildPackVariants(data.components);
  if (pack.error) errors.push(pack.error);

  return { errors, priceCents, compareAtCents, allocation, pack };
}

/** Crée ou met à jour le bundle (produit pack Shopify + base de données). */
export async function saveBundle(
  admin: Admin,
  shop: string,
  data: BundleFormData,
  bundleId: number | null,
  options: SaveOptions = {},
): Promise<SaveResult> {
  const { errors, priceCents, compareAtCents, allocation, pack } = validateBundle(data);
  if (errors.length > 0) return { ok: false, errors };

  // Un pack ne peut pas contenir un autre pack.
  const nested = await prisma.bundle.findFirst({
    where: { shop, productId: { in: data.components.flatMap((c) => componentProductIds(c)) } },
  });
  if (nested) {
    return { ok: false, errors: [`« ${nested.title} » est déjà un bundle : il ne peut pas être un composant.`] };
  }

  const existing = bundleId
    ? await prisma.bundle.findFirst({ where: { id: bundleId, shop } })
    : null;
  if (bundleId && !existing) return { ok: false, errors: ["Bundle introuvable."] };

  // État avant modification, pour pouvoir annuler.
  const before =
    existing && !options.skipHistory
      ? (await loadBundleForm(admin, shop, existing.id))?.form ?? null
      : null;

  // Variantes déjà présentes sur le pack : on les réutilise pour garder leurs identifiants.
  // On les retrouve d'abord par les IDENTIFIANTS des variantes composants (jamais par le nom) :
  // renommer une taille ne recrée donc pas la variante du pack.
  const existingByPicks = new Map<string, string>();
  const existingByOptions = new Map<string, string>();
  if (existing) {
    const data = await gql<{
      product: {
        variants: {
          nodes: {
            id: string;
            selectedOptions: { name: string; value: string }[];
            bundle: { jsonValue: BundleMetafield | null } | null;
          }[];
        };
      } | null;
    }>(
      admin,
      `#graphql
      query BundleVariants($id: ID!) {
        product(id: $id) {
          variants(first: 250) {
            nodes {
              id
              selectedOptions { name value }
              bundle: metafield(namespace: "$app", key: "bundle") { jsonValue }
            }
          }
        }
      }`,
      { id: existing.productId },
    );
    for (const v of data.product?.variants.nodes ?? []) {
      const picks = v.bundle?.jsonValue?.components?.map((c) => c.id);
      if (picks?.length) existingByPicks.set(picks.join("|"), v.id);
      existingByOptions.set(v.selectedOptions.map((o) => `${o.name}:${o.value}`).join("|"), v.id);
    }
  }
  const used = new Set<string>();
  const existingIdFor = (variant: (typeof pack.variants)[number]) => {
    const byPicks = existingByPicks.get(variant.picks.map((p) => p.id).join("|"));
    const id = byPicks ?? existingByOptions.get(variant.key);
    if (!id || used.has(id)) return undefined;
    used.add(id);
    return id;
  };

  const multipleVariants = pack.variants.length > 1;
  const tags = data.tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  const variants = pack.variants.map((variant, index) => {
    const metafield: BundleMetafield = {
      v: 1,
      price: priceCents,
      components: variant.picks.map((pick, i) => ({
        id: pick.id,
        qty: data.components[i].quantity,
        amount: allocation.amounts[i],
      })),
    };
    const sku = data.sku.trim()
      ? multipleVariants
        ? `${data.sku.trim()}-${index + 1}`
        : data.sku.trim()
      : undefined;
    return {
      ...((id) => (id ? { id } : {}))(existingIdFor(variant)),
      optionValues: variant.optionValues,
      price: centsToString(priceCents),
      compareAtPrice: compareAtCents ? centsToString(compareAtCents) : null,
      // Le pack ne se vend qu'avec ses composants (sécurité si la fonction ne tourne pas).
      requiresComponents: true,
      // Le stock du pack est recalculé juste après (produit le moins disponible).
      ...(sku ? { inventoryItem: { sku } } : {}),
      metafields: [
        {
          namespace: METAFIELD_NAMESPACE,
          key: METAFIELD_KEY,
          type: "json",
          value: JSON.stringify(metafield),
        },
      ],
    };
  });

  const input = {
    title: data.title.trim(),
    descriptionHtml: data.descriptionHtml,
    status: data.status,
    tags,
    productOptions: pack.options.map((o) => ({
      name: o.name,
      values: o.values.map((name) => ({ name })),
    })),
    variants,
  };

  const result = await gql<{
    productSet: {
      product: { id: string; title: string; status: string } | null;
      userErrors: { field: string[] | null; message: string }[];
    };
  }>(
    admin,
    `#graphql
    mutation SaveBundleProduct($input: ProductSetInput!, $identifier: ProductSetIdentifiers) {
      productSet(input: $input, identifier: $identifier, synchronous: true) {
        product { id title status }
        userErrors { field message }
      }
    }`,
    {
      input,
      identifier: existing ? { id: existing.productId } : null,
    },
  );

  const userErrors = result.productSet.userErrors;
  if (userErrors.length > 0 || !result.productSet.product) {
    return {
      ok: false,
      errors: userErrors.length
        ? userErrors.map((e) => `Shopify : ${e.message}`)
        : ["Shopify n'a pas renvoyé le produit."],
    };
  }
  const product = result.productSet.product;

  // Composition lisible, toujours visible dans la fiche produit (section Métachamps).
  await writeComposition(admin, product.id, compositionText(data.components, allocation.amounts));

  // Variantes déjà vues pour chaque produit (pour repérer les nouvelles à la prochaine synchro).
  const previousKnown = new Map<string, string>();
  if (existing) {
    const rows = await prisma.bundleComponent.findMany({ where: { bundleId: existing.id } });
    rows.forEach((r) => {
      if (!r.isChoice) previousKnown.set(r.productId, r.knownVariantsJson);
    });
  }

  // Produits nouveaux dans le bundle : on note toutes leurs variantes actuelles.
  const missingKnown = data.components
    .filter((c) => !c.choice && !previousKnown.has(c.productId))
    .map((c) => c.productId);
  if (missingKnown.length > 0) {
    const known = await gql<{
      nodes: ({ id: string; variants: { nodes: { id: string }[] } } | null)[];
    }>(
      admin,
      `#graphql
      query KnownVariants($ids: [ID!]!) {
        nodes(ids: $ids) { ... on Product { id variants(first: 250) { nodes { id } } } }
      }`,
      { ids: missingKnown },
    );
    for (const n of known.nodes) {
      if (n && "id" in n) previousKnown.set(n.id, JSON.stringify(n.variants.nodes.map((v) => v.id)));
    }
  }

  const componentRows = data.components.map((c, i) => ({
    // Un « choix au client » ne reçoit jamais de nouvelles variantes automatiquement.
    knownVariantsJson: c.choice ? "[]" : previousKnown.get(c.productId) ?? "[]",
    position: i,
    productId: c.productId,
    isChoice: !!c.choice,
    productIds: c.choice ? productIdsKey(componentProductIds(c)) : "",
    productTitle: c.productTitle,
    quantity: c.quantity,
    variantsJson: JSON.stringify(c.variants),
    amountCents: allocation.amounts[i],
    percent: data.priceMode === "percent" ? toNumber(c.value) : null,
    locked: data.priceMode === "eur" && !!c.locked,
  }));

  const bundleData = {
    includeNewVariants: data.includeNewVariants ?? true,
    // Enregistrer depuis l'app vaut décision : l'alerte est levée.
    alert: null,
    shop,
    productId: product.id,
    title: product.title,
    status: product.status,
    priceMode: data.priceMode,
    priceCents,
    compareAtCents,
    variantCount: pack.variants.length,
  };

  const saved = await prisma.$transaction(async (tx) => {
    if (existing) {
      await tx.bundleComponent.deleteMany({ where: { bundleId: existing.id } });
      return tx.bundle.update({
        where: { id: existing.id },
        data: { ...bundleData, components: { create: componentRows } },
      });
    }
    return tx.bundle.create({
      data: { ...bundleData, components: { create: componentRows } },
    });
  });

  // Stock du pack sur la boutique (épuisé si un produit manque).
  try {
    await refreshPackInventory(admin, product.id);
  } catch (error) {
    console.error("[BOBW] stock du pack :", error);
  }

  if (before && existing) {
    await prisma.bundleHistory.create({
      data: {
        shop,
        bundleId: existing.id,
        groupId: options.groupId ?? crypto.randomUUID(),
        label: options.label ?? `Modification de « ${saved.title} »`,
        before: JSON.stringify(before),
      },
    });
  }

  return { ok: true, bundleId: saved.id };
}

/** Données du formulaire pour un bundle existant (produit Shopify + base de données). */
export async function loadBundleForm(admin: Admin, shop: string, bundleId: number) {
  // Récupère d'abord un éventuel changement de prix fait dans la fiche produit Shopify.
  const sync = await syncPriceFromShopify(admin, shop, bundleId);
  const bundle = await prisma.bundle.findFirst({
    where: { id: bundleId, shop },
    include: { components: { orderBy: { position: "asc" } } },
  });
  if (!bundle) return null;

  const data = await gql<{
    product: {
      id: string;
      title: string;
      descriptionHtml: string;
      status: "ACTIVE" | "DRAFT" | "ARCHIVED";
      tags: string[];
      variants: { nodes: { sku: string | null }[] };
    } | null;
  }>(
    admin,
    `#graphql
    query BundleProduct($id: ID!) {
      product(id: $id) {
        id title descriptionHtml status tags
        variants(first: 1) { nodes { sku } }
      }
    }`,
    { id: bundle.productId },
  );

  const product = data.product;
  const firstSku = product?.variants.nodes[0]?.sku ?? "";
  const sku = bundle.variantCount > 1 ? firstSku.replace(/-1$/, "") : firstSku;

  const form: BundleFormData = {
    title: product?.title ?? bundle.title,
    descriptionHtml: product?.descriptionHtml ?? "",
    status: (product?.status ?? bundle.status) as BundleFormData["status"],
    tags: (product?.tags ?? []).join(", "),
    sku,
    price: centsToString(bundle.priceCents),
    compareAtPrice: bundle.compareAtCents ? centsToString(bundle.compareAtCents) : "",
    priceMode: bundle.priceMode as PriceMode,
    includeNewVariants: bundle.includeNewVariants,
    components: bundle.components.map((c) => ({
      productId: c.productId,
      productTitle: c.productTitle,
      quantity: c.quantity,
      variants: JSON.parse(c.variantsJson) as ComponentVariant[],
      value:
        bundle.priceMode === "percent"
          ? String(c.percent ?? "")
          : centsToString(c.amountCents),
      locked: c.locked,
      choice: c.isChoice,
    })),
  };

  const images = await fetchProductImages(admin, form.components.map((c) => c.productId));
  form.components = form.components.map((c) => ({ ...c, imageUrl: images.get(c.productId) ?? null }));

  const stock = (await computeStocks(admin, [bundle])).get(bundle.id) ?? null;

  return {
    bundle,
    form,
    stock,
    productMissing: !product,
    priceSynced: sync.changed,
    mixedPrices: sync.mixedPrices,
  };
}

/** Liste des bundles de la boutique, avec les infos à jour du produit Shopify. */
export async function listBundles(admin: Admin, shop: string) {
  // Prix modifiés dans Shopify depuis le dernier passage : on les récupère d'abord.
  const known = await prisma.bundle.findMany({ where: { shop } });
  if (known.length > 0) {
    const prices = await gql<{
      nodes: ({ id: string; variants: { nodes: { price: string; compareAtPrice: string | null }[] } } | null)[];
    }>(
      admin,
      `#graphql
      query BundleListPrices($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on Product { id variants(first: 1) { nodes { price compareAtPrice } } }
        }
      }`,
      { ids: known.map((b) => b.productId) },
    );
    for (const b of known) {
      const node = prices.nodes.find((n) => n && n.id === b.productId);
      const v = node?.variants?.nodes[0];
      if (!v) continue;
      const compareAt = v.compareAtPrice ? toCents(v.compareAtPrice) : null;
      if (toCents(v.price) !== b.priceCents || (compareAt || null) !== (b.compareAtCents || null)) {
        await syncPriceFromShopify(admin, shop, b.id);
      }
    }
  }

  const bundles = await prisma.bundle.findMany({
    where: { shop },
    include: { components: { orderBy: { position: "asc" } } },
    orderBy: { updatedAt: "desc" },
  });
  if (bundles.length === 0) return [];

  const data = await gql<{
    nodes: ({
      id: string;
      title: string;
      status: string;
      totalInventory: number | null;
      composition: { value: string } | null;
      featuredMedia: { preview: { image: { url: string } | null } | null } | null;
    } | null)[];
  }>(
    admin,
    `#graphql
    query BundleProducts($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on Product {
          id title status totalInventory
          featuredMedia { preview { image { url(transform: { maxWidth: 80 }) } } }
          composition: metafield(namespace: "$app", key: "bundle_composition") { value }
        }
      }
    }`,
    { ids: bundles.map((b) => b.productId) },
  );
  const byId = new Map(
    data.nodes.filter((n): n is NonNullable<typeof n> => !!n && "id" in n).map((n) => [n.id, n]),
  );

  // Bundles créés avant l'ajout de la composition visible : on la remplit.
  for (const b of bundles) {
    const product = byId.get(b.productId);
    if (product && !product.composition?.value) {
      await writeComposition(
        admin,
        b.productId,
        compositionText(
          b.components.map((c) => ({
            productTitle: c.productTitle,
            quantity: c.quantity,
            variants: JSON.parse(c.variantsJson) as ComponentVariant[],
          })),
          b.components.map((c) => c.amountCents),
        ),
      );
    }
  }

  const componentImages = await fetchProductImages(
    admin,
    bundles.flatMap((b) => b.components.map((c) => c.productId)),
  );
  const stocks = await computeStocks(admin, bundles);

  return bundles.map((b) => {
    const product = byId.get(b.productId);
    const normalCents = normalPriceCents(
      b.components.map((c) => ({
        quantity: c.quantity,
        variants: JSON.parse(c.variantsJson) as ComponentVariant[],
      })),
    );
    return {
      id: b.id,
      productId: b.productId,
      title: product?.title ?? b.title,
      status: product?.status ?? "SUPPRIMÉ",
      productMissing: !product,
      imageUrl: product?.featuredMedia?.preview?.image?.url ?? null,
      price: centsToString(b.priceCents),
      compareAtPrice: b.compareAtCents ? centsToString(b.compareAtCents) : null,
      priceMode: b.priceMode,
      variantCount: b.variantCount,
      priceCents: b.priceCents,
      normalCents,
      alert: b.alert,
      stock: stocks.get(b.id) ?? null,
      components: b.components.map((c) => ({
        productId: c.productId,
        /** Tous les produits du composant (plusieurs pour un « choix au client »). */
        productIds: c.isChoice ? c.productIds.split(",").filter(Boolean) : [c.productId],
        choice: c.isChoice,
        title: c.productTitle,
        quantity: c.quantity,
        amount: centsToString(c.amountCents),
        amountCents: c.amountCents,
        imageUrl: componentImages.get(c.productId) ?? null,
      })),
      updatedAt: b.updatedAt.toISOString(),
    };
  });
}

/** Supprime le bundle : le produit pack dans Shopify (si demandé) et la fiche dans l'app. */
export async function deleteBundle(
  admin: Admin,
  shop: string,
  bundleId: number,
  deleteProduct: boolean,
) {
  const bundle = await prisma.bundle.findFirst({ where: { id: bundleId, shop } });
  if (!bundle) return { ok: false, errors: ["Bundle introuvable."] };

  if (deleteProduct) {
    const data = await gql<{
      productDelete: { userErrors: { message: string }[] };
    }>(
      admin,
      `#graphql
      mutation DeleteBundleProduct($input: ProductDeleteInput!) {
        productDelete(input: $input) { deletedProductId userErrors { message } }
      }`,
      { input: { id: bundle.productId } },
    );
    const errs = data.productDelete.userErrors;
    // Si le produit n'existe déjà plus, on continue quand même.
    if (errs.length > 0 && !errs.some((e) => /not exist|introuvable|not found/i.test(e.message))) {
      return { ok: false, errors: errs.map((e) => `Shopify : ${e.message}`) };
    }
  }
  await prisma.bundle.delete({ where: { id: bundle.id } });
  await prisma.bundleHistory.deleteMany({ where: { shop, bundleId: bundle.id } });
  return { ok: true, errors: [] };
}

/**
 * Active la fonction Cart Transform sur la boutique (une seule fois).
 * C'est elle qui découpe le pack au panier avec le prix choisi par composant.
 */
export async function ensureCartTransform(admin: Admin) {
  try {
    const data = await gql<{
      cartTransforms: { nodes: { id: string; functionId: string }[] };
    }>(
      admin,
      `#graphql
      query CartTransforms { cartTransforms(first: 5) { nodes { id functionId } } }`,
    );
    if (data.cartTransforms.nodes.length > 0) return { active: true as const };

    const created = await gql<{
      cartTransformCreate: {
        cartTransform: { id: string } | null;
        userErrors: { message: string }[];
      };
    }>(
      admin,
      `#graphql
      mutation ActivateCartTransform($handle: String!) {
        cartTransformCreate(functionHandle: $handle, blockOnFailure: false) {
          cartTransform { id }
          userErrors { message }
        }
      }`,
      { handle: CART_TRANSFORM_HANDLE },
    );
    const errors = created.cartTransformCreate.userErrors;
    if (errors.length > 0) {
      return { active: false as const, error: errors.map((e) => e.message).join(" ") };
    }
    return { active: true as const };
  } catch (error) {
    return { active: false as const, error: (error as Error).message };
  }
}

/**
 * Synchronisation Shopify -> app : si le prix (ou le prix barré) a été modifié
 * dans la fiche produit Shopify, on met à jour l'app.
 * Les parts de chaque produit sont recalculées au prorata (ou selon les % en mode %),
 * et le metafield lu par la fonction du panier est mis à jour.
 * Renvoie aussi `mixedPrices` si les variantes du pack n'ont pas toutes le même prix.
 */
export async function syncPriceFromShopify(admin: Admin, shop: string, bundleId: number) {
  const bundle = await prisma.bundle.findFirst({
    where: { id: bundleId, shop },
    include: { components: { orderBy: { position: "asc" } } },
  });
  if (!bundle) return { changed: false, mixedPrices: false };

  const data = await gql<{
    product: {
      variants: {
        nodes: {
          id: string;
          price: string;
          compareAtPrice: string | null;
          bundle: { jsonValue: BundleMetafield | null } | null;
        }[];
      };
    } | null;
  }>(
    admin,
    `#graphql
    query BundlePrices($id: ID!) {
      product(id: $id) {
        variants(first: 250) {
          nodes {
            id price compareAtPrice
            bundle: metafield(namespace: "$app", key: "bundle") { jsonValue }
          }
        }
      }
    }`,
    { id: bundle.productId },
  );
  const variants = data.product?.variants.nodes ?? [];
  if (variants.length === 0) return { changed: false, mixedPrices: false };

  const shopifyPrice = toCents(variants[0].price);
  const shopifyCompareAt = variants[0].compareAtPrice ? toCents(variants[0].compareAtPrice) : null;
  const mixedPrices = variants.some((v) => toCents(v.price) !== shopifyPrice);

  const priceChanged = Number.isFinite(shopifyPrice) && shopifyPrice > 0 && shopifyPrice !== bundle.priceCents;
  const compareAtChanged = (shopifyCompareAt || null) !== (bundle.compareAtCents || null);
  if (!priceChanged && !compareAtChanged) return { changed: false, mixedPrices };

  // Nouvelles parts : selon les % (mode %) ou au prorata des anciennes parts.
  const quantities = bundle.components.map((c) => c.quantity);
  const weights =
    bundle.priceMode === "percent"
      ? bundle.components.map((c) => c.percent ?? 0)
      : bundle.components.map((c) => c.amountCents);
  // Mode € : les montants verrouillés ne bougent pas, les autres s'ajustent.
  const keptLocked =
    priceChanged && bundle.priceMode === "eur" && bundle.components.some((c) => c.locked)
      ? splitKeepingLocked(
          shopifyPrice,
          bundle.components.map((c) => c.amountCents),
          bundle.components.map((c) => c.locked),
          quantities,
        )
      : null;
  const amounts = keptLocked
    ? keptLocked
    : priceChanged
      ? splitByWeights(shopifyPrice, weights, quantities)
      : bundle.components.map((c) => c.amountCents);
  const newPrice = priceChanged ? shopifyPrice : bundle.priceCents;

  await prisma.$transaction([
    prisma.bundle.update({
      where: { id: bundle.id },
      data: { priceCents: newPrice, compareAtCents: shopifyCompareAt || null },
    }),
    ...bundle.components.map((c, i) =>
      prisma.bundleComponent.update({ where: { id: c.id }, data: { amountCents: amounts[i] } }),
    ),
  ]);

  if (priceChanged) {
    await writeComposition(
      admin,
      bundle.productId,
      compositionText(
        bundle.components.map((c) => ({
          productTitle: c.productTitle,
          quantity: c.quantity,
          variants: JSON.parse(c.variantsJson) as ComponentVariant[],
        })),
        amounts,
      ),
    );
    // Met à jour la composition lue par la fonction du panier (25 variantes par appel).
    const metafields = variants
      .filter((v) => v.bundle?.jsonValue?.components?.length)
      .map((v) => {
        const current = v.bundle!.jsonValue!;
        const value: BundleMetafield = {
          v: 1,
          price: newPrice,
          components: current.components.map((c, i) => ({ ...c, amount: amounts[i] ?? c.amount })),
        };
        return {
          ownerId: v.id,
          namespace: METAFIELD_NAMESPACE,
          key: METAFIELD_KEY,
          type: "json",
          value: JSON.stringify(value),
        };
      });
    for (let i = 0; i < metafields.length; i += 25) {
      await gql(
        admin,
        `#graphql
        mutation UpdateBundleMetafields($metafields: [MetafieldsSetInput!]!) {
          metafieldsSet(metafields: $metafields) { userErrors { message } }
        }`,
        { metafields: metafields.slice(i, i + 25) },
      );
    }
  }

  return { changed: true, mixedPrices };
}


// ---------- Phase 2 : édition rapide, actions groupées, historique ----------

export type QuickChange = {
  title?: string;
  /** "set" : nouveau prix en € ; "percent" : +10 ou -15 (%) */
  price?: { mode: "set" | "percent"; value: string };
  status?: BundleFormData["status"];
  addTags?: string[];
  removeTags?: string[];
  /** Ajouter un produit au bundle. amount = sa part du prix en €. */
  addComponent?: {
    productId: string;
    productTitle: string;
    variants: ComponentVariant[];
    quantity: number;
    amount: string;
    /** true : le prix du pack augmente de amount ; false : les autres parts baissent. */
    increasePrice: boolean;
  };
  /** Remplacer un produit par un autre (même quantité, même part du prix). */
  replaceComponent?: {
    fromProductId: string;
    productId: string;
    productTitle: string;
    variants: ComponentVariant[];
  };
};

/** Applique une modification rapide à plusieurs bundles (une seule entrée d'historique). */
export async function quickUpdateBundles(
  admin: Admin,
  shop: string,
  items: { id: number; change: QuickChange }[],
  label: string,
) {
  const groupId = crypto.randomUUID();
  const results: { id: number; title: string; ok: boolean; errors: string[] }[] = [];

  for (const { id, change } of items) {
    const loaded = await loadBundleForm(admin, shop, id);
    if (!loaded) {
      results.push({ id, title: `#${id}`, ok: false, errors: ["Bundle introuvable."] });
      continue;
    }
    const form = { ...loaded.form };

    if (change.title !== undefined && change.title.trim()) form.title = change.title.trim();
    if (change.status) form.status = change.status;

    if (change.addTags?.length || change.removeTags?.length) {
      const tags = new Set(form.tags.split(",").map((t) => t.trim()).filter(Boolean));
      change.addTags?.forEach((t) => tags.add(t));
      const remove = new Set((change.removeTags ?? []).map((t) => t.toLowerCase()));
      form.tags = [...tags].filter((t) => !remove.has(t.toLowerCase())).join(", ");
    }

    if (change.replaceComponent) {
      const r = change.replaceComponent;
      const index = form.components.findIndex((c) => !c.choice && c.productId === r.fromProductId);
      if (index === -1) {
        results.push({ id, title: form.title, ok: false, errors: ["Ne contient pas le produit à remplacer."] });
        continue;
      }
      if (form.components.some((c) => c.productId === r.productId)) {
        results.push({ id, title: form.title, ok: false, errors: [`Contient déjà « ${r.productTitle} ».`] });
        continue;
      }
      form.components = form.components.map((c, i) =>
        i === index
          ? { ...c, productId: r.productId, productTitle: r.productTitle, variants: r.variants }
          : c,
      );
    }

    if (change.addComponent) {
      const a = change.addComponent;
      if (form.components.some((c) => c.productId === a.productId)) {
        results.push({ id, title: form.title, ok: false, errors: [`Contient déjà « ${a.productTitle} ».`] });
        continue;
      }
      const added = addComponentToForm(form, a);
      if ("error" in added) {
        results.push({ id, title: form.title, ok: false, errors: [added.error] });
        continue;
      }
      form.price = added.price;
      form.components = added.components;
    }

    if (change.price) {
      const oldCents = toCents(form.price);
      let newCents: number;
      if (change.price.mode === "set") {
        newCents = toCents(change.price.value);
      } else {
        const pct = toNumber(change.price.value);
        newCents = Number.isFinite(pct) ? Math.round(oldCents * (1 + pct / 100)) : NaN;
      }
      if (!Number.isFinite(newCents) || newCents <= 0) {
        results.push({ id, title: form.title, ok: false, errors: ["Nouveau prix invalide."] });
        continue;
      }
      form.price = centsToString(newCents);
      form.components = rescaleComponents(form.priceMode, form.components, newCents);
    }

    try {
      const result = await saveBundle(admin, shop, form, id, { groupId, label });
      results.push({ id, title: form.title, ok: result.ok, errors: result.ok ? [] : result.errors });
    } catch (error) {
      results.push({ id, title: form.title, ok: false, errors: [(error as Error).message] });
    }
  }
  return results;
}

/** Dernière action qu'on peut annuler. */
export async function getLastAction(shop: string) {
  const last = await prisma.bundleHistory.findFirst({
    where: { shop, undone: false },
    orderBy: { id: "desc" },
  });
  if (!last) return null;
  const count = await prisma.bundleHistory.count({
    where: { shop, groupId: last.groupId, undone: false },
  });
  return { label: last.label, count, createdAt: last.createdAt.toISOString() };
}

/** Annule la dernière action (toutes les modifications faites en même temps). */
export async function undoLastAction(admin: Admin, shop: string) {
  const last = await prisma.bundleHistory.findFirst({
    where: { shop, undone: false },
    orderBy: { id: "desc" },
  });
  if (!last) return { ok: false, errors: ["Rien à annuler."], label: "" };

  const entries = await prisma.bundleHistory.findMany({
    where: { shop, groupId: last.groupId, undone: false },
    orderBy: { id: "desc" },
  });
  const errors: string[] = [];
  for (const entry of entries) {
    const before = JSON.parse(entry.before) as BundleFormData;
    try {
      const result = await saveBundle(admin, shop, before, entry.bundleId, { skipHistory: true });
      if (!result.ok) errors.push(...result.errors);
    } catch (error) {
      errors.push((error as Error).message);
    }
    await prisma.bundleHistory.update({ where: { id: entry.id }, data: { undone: true } });
  }
  return { ok: errors.length === 0, errors, label: last.label };
}

/** Historique récent (affiché sous la liste). */
export async function getHistory(shop: string, take = 15) {
  const rows = await prisma.bundleHistory.findMany({
    where: { shop },
    orderBy: { id: "desc" },
    take: 200,
  });
  const groups: { groupId: string; label: string; count: number; undone: boolean; createdAt: string }[] = [];
  for (const row of rows) {
    const g = groups.find((x) => x.groupId === row.groupId);
    if (g) g.count++;
    else
      groups.push({
        groupId: row.groupId,
        label: row.label,
        count: 1,
        undone: row.undone,
        createdAt: row.createdAt.toISOString(),
      });
  }
  return groups.slice(0, take);
}

/**
 * Ajoute un produit au formulaire d'un bundle en gardant une répartition valide.
 * - increasePrice : le pack coûte « amount » de plus, les autres parts ne bougent pas.
 * - sinon : le prix du pack ne bouge pas, les autres parts baissent au prorata.
 */
function addComponentToForm(
  form: BundleFormData,
  a: NonNullable<QuickChange["addComponent"]>,
): { price: string; components: ComponentInput[] } | { error: string } {
  const oldPrice = toCents(form.price);
  const amount = form.priceMode === "auto" ? 0 : toCents(a.amount);
  if (form.priceMode !== "auto" && (!Number.isFinite(amount) || amount < 0)) {
    return { error: "Part du prix du nouveau produit invalide." };
  }
  const quantity = Math.max(1, Math.floor(a.quantity || 1));
  if (amount % quantity !== 0) {
    return { error: `La part du nouveau produit doit se diviser par sa quantité (${quantity}).` };
  }
  const current = computeAllocation(form.priceMode, oldPrice, form.components);
  if (!current.ok) return { error: current.error ?? "Répartition actuelle invalide." };

  const newPrice = a.increasePrice ? oldPrice + amount : oldPrice;
  if (!a.increasePrice && amount >= oldPrice) {
    return { error: "La part du nouveau produit dépasse le prix du pack." };
  }
  const quantities = form.components.map((c) => c.quantity);
  const others = a.increasePrice
    ? current.amounts
    : ((form.priceMode === "eur"
        ? splitKeepingLocked(oldPrice - amount, current.amounts, form.components.map((c) => !!c.locked), quantities)
        : null) ?? splitByWeights(oldPrice - amount, current.amounts, quantities));
  const amounts = [...others, amount];

  const newComponent: ComponentInput = {
    productId: a.productId,
    productTitle: a.productTitle,
    quantity,
    variants: a.variants,
    value: "",
  };
  const components = [...form.components, newComponent];

  if (form.priceMode === "eur") {
    components.forEach((c, i) => (c.value = centsToString(amounts[i])));
  } else if (form.priceMode === "percent") {
    // Pourcentages à 2 décimales ; l'arrondi va sur le dernier pour faire 100 % pile.
    const pct = amounts.map((x) => Math.round((x / newPrice) * 10000));
    pct[pct.length - 1] += 10000 - pct.reduce((sum, x) => sum + x, 0);
    components.forEach((c, i) => (c.value = String(pct[i] / 100)));
  }
  return { price: centsToString(newPrice), components: components.map((c) => ({ ...c })) };
}

// ---------- Phase 3 : stock du pack ----------

export type BundleStock = {
  /** Packs disponibles pour la variante du pack la moins disponible (null = illimité). */
  min: number | null;
  max: number | null;
  /** Variantes du pack en rupture. */
  outOfStock: number;
  variants: number;
};

/**
 * Stock de chaque bundle = pour chaque variante du pack, le minimum sur ses produits
 * de (stock du produit ÷ quantité dans le pack). Les produits sans suivi de stock comptent comme illimités.
 */
export async function computeStocks(
  admin: Admin,
  bundles: { id: number; components: { quantity: number; variantsJson: string; productTitle: string; productId: string }[] }[],
) {
  const variantIds = [
    ...new Set(
      bundles.flatMap((b) =>
        b.components.flatMap((c) => (JSON.parse(c.variantsJson) as ComponentVariant[]).map((v) => v.id)),
      ),
    ),
  ];
  const stock = new Map<string, number | null>();
  for (let i = 0; i < variantIds.length; i += 250) {
    const data = await gql<{
      nodes: ({ id: string; inventoryQuantity: number | null; inventoryItem: { tracked: boolean } } | null)[];
    }>(
      admin,
      `#graphql
      query ComponentStock($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on ProductVariant { id inventoryQuantity inventoryItem { tracked } }
        }
      }`,
      { ids: variantIds.slice(i, i + 250) },
    );
    for (const n of data.nodes) {
      if (n && "id" in n) stock.set(n.id, n.inventoryItem.tracked ? Math.max(0, n.inventoryQuantity ?? 0) : null);
    }
  }

  const result = new Map<number, BundleStock>();
  for (const b of bundles) {
    const pack = buildPackVariants(
      b.components.map((c) => ({
        productId: c.productId,
        productTitle: c.productTitle,
        quantity: c.quantity,
        variants: JSON.parse(c.variantsJson) as ComponentVariant[],
        value: "",
      })),
    );
    const perVariant = pack.variants.map((v) =>
      v.picks.reduce<number | null>((min, pick, i) => {
        if (!stock.has(pick.id)) return 0; // variante supprimée
        const qty = stock.get(pick.id);
        if (qty === null || qty === undefined) return min;
        const packs = Math.floor(qty / Math.max(1, b.components[i].quantity));
        return min === null ? packs : Math.min(min, packs);
      }, null),
    );
    const finite = perVariant.filter((x): x is number => x !== null);
    result.set(b.id, {
      min: finite.length ? Math.min(...finite) : null,
      max: finite.length && finite.length === perVariant.length ? Math.max(...finite) : null,
      outOfStock: perVariant.filter((x) => x === 0).length,
      variants: perVariant.length,
    });
  }
  return result;
}
