// Phase 3 : synchronisation automatique des bundles quand un produit composant change.
// Appelée par les webhooks Shopify (products/update, products/delete)
// et par le bouton « Synchroniser maintenant ».
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { loadBundleForm, saveBundle } from "./bundle.server";
import { componentUsesProduct, refreshAllPacks, refreshPacksContaining } from "./inventory.server";
import { buildPackVariants, choiceVariantTitle, type ComponentVariant } from "../lib/bundle-pricing";

type Admin = AdminApiContext;

type ShopifyProduct = {
  id: string;
  title: string;
  status: "ACTIVE" | "DRAFT" | "ARCHIVED" | "UNLISTED";
  variants: { nodes: { id: string; title: string; price: string }[] };
};

async function fetchProduct(admin: Admin, productId: string): Promise<ShopifyProduct | null> {
  const response = await admin.graphql(
    `#graphql
    query SyncProduct($id: ID!) {
      product(id: $id) {
        id title status
        variants(first: 250) { nodes { id title price } }
      }
    }`,
    { variables: { id: productId } },
  );
  const json = (await response.json()) as { data?: { product: ShopifyProduct | null } };
  return json.data?.product ?? null;
}

async function log(
  shop: string,
  bundle: { id: number; title: string } | null,
  kind: string,
  message: string,
  needsAction = false,
) {
  await prisma.syncLog.create({
    data: {
      shop,
      bundleId: bundle?.id ?? null,
      bundleTitle: bundle?.title ?? null,
      kind,
      message,
      needsAction,
    },
  });
}

/** Met le produit pack en brouillon et pose une alerte sur le bundle. */
async function flagBundle(
  admin: Admin,
  bundle: { id: number; productId: string; status: string },
  alert: string,
) {
  if (bundle.status === "ACTIVE") {
    await admin.graphql(
      `#graphql
      mutation DraftBundle($product: ProductUpdateInput!) {
        productUpdate(product: $product) { userErrors { message } }
      }`,
      { variables: { product: { id: bundle.productId, status: "DRAFT" } } },
    );
  }
  await prisma.bundle.update({
    where: { id: bundle.id },
    data: { alert, status: bundle.status === "ACTIVE" ? "DRAFT" : bundle.status },
  });
}

/**
 * Applique à tous les bundles concernés les changements d'un produit composant :
 * variante renommée, ajoutée, supprimée ; produit archivé ou supprimé.
 */
export async function syncProductChanges(admin: Admin, shop: string, productId: string) {
  const bundles = await prisma.bundle.findMany({
    where: { shop, components: { some: componentUsesProduct(productId) } },
    include: { components: { orderBy: { position: "asc" } } },
  });
  if (bundles.length === 0) return { bundles: 0, changes: 0 };

  const product = await fetchProduct(admin, productId);
  let changes = 0;

  for (const bundle of bundles) {
    // « Choix au client » qui contiennent ce produit
    const choiceIndexes = bundle.components
      .map((c, i) => (c.isChoice && c.productIds.includes(`,${productId},`) ? i : -1))
      .filter((i) => i !== -1);
    if (choiceIndexes.length > 0) {
      changes += await syncChoice(admin, shop, bundle, choiceIndexes, productId, product);
    }

    const component = bundle.components.find((c) => !c.isChoice && c.productId === productId);
    if (!component) continue;

    // Produit supprimé
    if (!product) {
      const msg = `Le produit « ${component.productTitle} » a été supprimé de Shopify. Le bundle est passé en brouillon : remplace ou retire ce produit.`;
      await flagBundle(admin, bundle, msg);
      await log(shop, bundle, "component-deleted", msg, true);
      changes++;
      continue;
    }

    // Produit archivé / brouillon
    if (product.status !== "ACTIVE" && product.status !== "UNLISTED") {
      if (bundle.alert === null || !bundle.alert.includes(product.title)) {
        const msg = `Le produit « ${product.title} » est ${product.status === "ARCHIVED" ? "archivé" : "en brouillon"}. Le bundle est passé en brouillon.`;
        await flagBundle(admin, bundle, msg);
        await log(shop, bundle, "component-archived", msg, true);
        changes++;
      }
      continue;
    }

    const now = new Map(product.variants.nodes.map((v) => [v.id, v]));
    const selected = JSON.parse(component.variantsJson) as ComponentVariant[];
    const known = new Set(JSON.parse(component.knownVariantsJson) as string[]);
    const firstSync = known.size === 0;
    const messages: string[] = [];
    let needsSave = false;

    // Variantes supprimées / renommées / prix
    const kept: ComponentVariant[] = [];
    for (const v of selected) {
      const current = now.get(v.id);
      if (!current) {
        messages.push(`variante « ${v.title} » de « ${product.title} » supprimée, retirée du bundle`);
        needsSave = true;
        continue;
      }
      if (current.title !== v.title) {
        messages.push(`variante « ${v.title} » renommée en « ${current.title} »`);
        needsSave = true;
      }
      kept.push({ id: v.id, title: current.title, price: current.price });
    }

    // Nouvelles variantes (ex. nouvelle taille)
    if (!firstSync && bundle.includeNewVariants && selected.length > 1) {
      for (const v of product.variants.nodes) {
        if (!known.has(v.id) && !kept.some((k) => k.id === v.id)) {
          kept.push({ id: v.id, title: v.title, price: v.price });
          messages.push(`nouvelle variante « ${v.title} » de « ${product.title} » ajoutée`);
          needsSave = true;
        }
      }
    }

    // Mémorise toutes les variantes vues
    await prisma.bundleComponent.update({
      where: { id: component.id },
      data: { knownVariantsJson: JSON.stringify(product.variants.nodes.map((v) => v.id)) },
    });

    if (kept.length === 0) {
      const msg = `Plus aucune variante choisie pour « ${product.title} ». Le bundle est passé en brouillon : choisis d’autres variantes.`;
      await flagBundle(admin, bundle, msg);
      await log(shop, bundle, "variant-removed", msg, true);
      changes++;
      continue;
    }

    if (product.title !== component.productTitle) {
      messages.push(`produit renommé en « ${product.title} »`);
      needsSave = true;
    }
    if (!needsSave) continue;

    // Applique au bundle (les variantes du pack sont recalculées, liées par identifiant).
    const loaded = await loadBundleForm(admin, shop, bundle.id);
    if (!loaded) continue;
    const form = loaded.form;
    form.components = form.components.map((c) =>
      !c.choice && c.productId === productId ? { ...c, productTitle: product.title, variants: kept } : c,
    );
    const pack = buildPackVariants(form.components);
    if (pack.error) {
      await log(shop, bundle, "error", `Synchro impossible : ${pack.error}`, true);
      continue;
    }
    const label = `Synchro auto : ${messages.join(" ; ")}`;
    const result = await saveBundle(admin, shop, form, bundle.id, { label });
    if (result.ok) {
      // L'enregistrement lève les alertes : on remet celle qui existait si besoin.
      if (bundle.alert) await prisma.bundle.update({ where: { id: bundle.id }, data: { alert: bundle.alert } });
      for (const m of messages) {
        const kind = m.includes("renomm") ? "rename" : m.includes("ajoutée") ? "variant-added" : "variant-removed";
        await log(shop, bundle, kind, m.charAt(0).toUpperCase() + m.slice(1) + ".");
      }
      changes++;
    } else {
      await log(shop, bundle, "error", `Synchro impossible : ${result.errors.join(" ")}`, true);
    }
  }

  // Le stock des packs suit celui du produit (variantes ajoutées/supprimées, etc.)
  try {
    await refreshPacksContaining(admin, shop, productId);
  } catch (error) {
    console.error("[BOBW] stock après synchro :", error);
  }

  return { bundles: bundles.length, changes };
}

/**
 * « Choix au client » : un produit du choix a changé.
 * Supprimé, archivé ou en brouillon : il est retiré du choix (le bundle passe en brouillon seulement si le choix devient vide).
 * Variante supprimée : retirée. Produit ou variante renommé : le nom de la possibilité suit.
 * Les nouvelles variantes ne sont jamais ajoutées automatiquement à un choix.
 */
async function syncChoice(
  admin: Admin,
  shop: string,
  bundle: { id: number; title: string; productId: string; status: string; alert: string | null },
  choiceIndexes: number[],
  productId: string,
  product: ShopifyProduct | null,
) {
  const loaded = await loadBundleForm(admin, shop, bundle.id);
  if (!loaded) return 0;
  const form = loaded.form;
  const messages: string[] = [];
  let needsAction = false;
  const available = product && (product.status === "ACTIVE" || product.status === "UNLISTED");
  const now = new Map((product?.variants.nodes ?? []).map((v) => [v.id, v]));

  for (const index of choiceIndexes) {
    const choice = form.components[index];
    if (!choice?.choice) continue;
    const kept: ComponentVariant[] = [];
    for (const v of choice.variants) {
      if ((v.productId ?? choice.productId) !== productId) {
        kept.push(v);
        continue;
      }
      if (!available) {
        const why = !product ? "supprimé de Shopify" : product.status === "ARCHIVED" ? "archivé" : "en brouillon";
        messages.push(`« ${v.title} » retiré du choix « ${choice.productTitle} » (produit ${why})`);
        needsAction = true;
        continue;
      }
      const current = now.get(v.id);
      if (!current) {
        messages.push(`« ${v.title} » retiré du choix « ${choice.productTitle} » (variante supprimée)`);
        continue;
      }
      const title = choiceVariantTitle(product.title, current.title);
      if (title !== v.title) messages.push(`« ${v.title} » renommé en « ${title} » dans « ${choice.productTitle} »`);
      if (title !== v.title || current.price !== v.price || v.productTitle !== product.title) {
        kept.push({ ...v, title, price: current.price, productTitle: product.title });
      } else {
        kept.push(v);
      }
    }
    if (kept.length === 0) {
      const msg = `Le choix « ${choice.productTitle} » n’a plus aucun produit. Le bundle est passé en brouillon : ajoute des produits au choix.`;
      await flagBundle(admin, bundle, msg);
      await log(shop, bundle, "variant-removed", msg, true);
      return 1;
    }
    form.components[index] = { ...choice, productId: kept[0].productId ?? choice.productId, variants: kept };
  }

  if (messages.length === 0) {
    // Seul le prix a pu changer : rien à enregistrer.
    return 0;
  }
  const pack = buildPackVariants(form.components);
  if (pack.error) {
    await log(shop, bundle, "error", `Synchro impossible : ${pack.error}`, true);
    return 0;
  }
  const result = await saveBundle(admin, shop, form, bundle.id, { label: `Synchro auto : ${messages.join(" ; ")}` });
  if (!result.ok) {
    await log(shop, bundle, "error", `Synchro impossible : ${result.errors.join(" ")}`, true);
    return 0;
  }
  if (bundle.alert) await prisma.bundle.update({ where: { id: bundle.id }, data: { alert: bundle.alert } });
  for (const m of messages) {
    const kind = m.includes("renomm") ? "rename" : "variant-removed";
    await log(shop, bundle, kind, m.charAt(0).toUpperCase() + m.slice(1) + ".", needsAction && !m.includes("renomm"));
  }
  return 1;
}

/** Synchronise tous les produits utilisés dans les bundles de la boutique. */
export async function syncAll(admin: Admin, shop: string) {
  const components = await prisma.bundleComponent.findMany({
    where: { bundle: { shop } },
    select: { productId: true, isChoice: true, productIds: true },
  });
  const productIds = [
    ...new Set(
      components.flatMap((c) => (c.isChoice ? c.productIds.split(",").filter(Boolean) : [c.productId])),
    ),
  ];
  let changes = 0;
  for (const id of productIds) {
    try {
      changes += (await syncProductChanges(admin, shop, id)).changes;
    } catch (error) {
      await log(shop, null, "error", `Erreur de synchro (${id}) : ${(error as Error).message}`, true);
    }
  }
  await refreshAllPacks(admin, shop);
  return { products: productIds.length, changes };
}

/** Journal + alertes en attente. */
export async function getSyncLog(shop: string) {
  const [logs, alerts] = await Promise.all([
    prisma.syncLog.findMany({ where: { shop }, orderBy: { id: "desc" }, take: 100 }),
    prisma.syncLog.findMany({
      where: { shop, needsAction: true, resolved: false },
      orderBy: { id: "desc" },
    }),
  ]);
  const serialize = (l: (typeof logs)[number]) => ({ ...l, createdAt: l.createdAt.toISOString() });
  return { logs: logs.map(serialize), alerts: alerts.map(serialize) };
}

export async function resolveAlert(shop: string, logId: number) {
  const entry = await prisma.syncLog.findFirst({ where: { id: logId, shop } });
  if (!entry) return;
  await prisma.syncLog.update({ where: { id: entry.id }, data: { resolved: true } });
  if (entry.bundleId) {
    const others = await prisma.syncLog.count({
      where: { shop, bundleId: entry.bundleId, needsAction: true, resolved: false },
    });
    if (others === 0) {
      await prisma.bundle.updateMany({ where: { id: entry.bundleId, shop }, data: { alert: null } });
    }
  }
}
