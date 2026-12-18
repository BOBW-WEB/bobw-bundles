// Phase 4 : export et import CSV des bundles.
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import {
  loadBundleForm,
  saveBundle,
  validateBundle,
  type BundleFormData,
} from "./bundle.server";
import { centsToString, choiceVariantTitle, type ComponentVariant, type PriceMode } from "../lib/bundle-pricing";
import type { CsvRow } from "../lib/csv";

type Admin = AdminApiContext;

const euros = (cents: number) => centsToString(cents).replace(".", ",");

/** Une ligne par produit de chaque bundle. */
export async function exportBundles(admin: Admin, shop: string): Promise<CsvRow[]> {
  const bundles = await prisma.bundle.findMany({
    where: { shop },
    include: { components: { orderBy: { position: "asc" } } },
    orderBy: { title: "asc" },
  });
  if (bundles.length === 0) return [];

  const response = await admin.graphql(
    `#graphql
    query ExportProducts($ids: [ID!]!) {
      nodes(ids: $ids) {
        ... on Product { id title status tags variants(first: 1) { nodes { sku } } }
      }
    }`,
    { variables: { ids: bundles.map((b) => b.productId) } },
  );
  const json = (await response.json()) as {
    data?: {
      nodes: ({ id: string; title: string; status: string; tags: string[]; variants: { nodes: { sku: string | null }[] } } | null)[];
    };
  };
  const products = new Map(
    (json.data?.nodes ?? []).filter((n): n is NonNullable<typeof n> => !!n && "id" in n).map((n) => [n.id, n]),
  );

  const rows: CsvRow[] = [];
  for (const b of bundles) {
    const p = products.get(b.productId);
    const sku = p?.variants.nodes[0]?.sku ?? "";
    for (const c of b.components) {
      const variants = JSON.parse(c.variantsJson) as ComponentVariant[];
      rows.push({
        bundle_id: String(b.id),
        titre_pack: p?.title ?? b.title,
        statut: p?.status ?? b.status,
        prix_pack: euros(b.priceCents),
        prix_barre: b.compareAtCents ? euros(b.compareAtCents) : "",
        mode_repartition: b.priceMode,
        sku: b.variantCount > 1 ? sku.replace(/-1$/, "") : sku,
        tags: (p?.tags ?? []).join(", "),
        nouvelles_variantes: b.includeNewVariants ? "oui" : "non",
        // « Choix au client » : tous les produits du choix, séparés par |
        produit_id: c.isChoice ? c.productIds.split(",").filter(Boolean).join("|") : c.productId,
        produit: c.productTitle,
        quantite: String(c.quantity),
        variantes_ids: variants.map((v) => v.id).join("|"),
        variantes: variants.map((v) => v.title).join("|"),
        part: b.priceMode === "percent" ? String(c.percent ?? "").replace(".", ",") : euros(c.amountCents),
      });
    }
  }
  return rows;
}

export type ImportResult = {
  key: string;
  title: string;
  action: "create" | "update";
  ok: boolean;
  errors: string[];
};

const toProductGid = (v: string) => (v.startsWith("gid://") ? v : `gid://shopify/Product/${v.trim()}`);
const toVariantGid = (v: string) => (v.startsWith("gid://") ? v : `gid://shopify/ProductVariant/${v.trim()}`);

function parseMode(v: string): PriceMode {
  const s = v.trim().toLowerCase();
  if (s === "percent" || s === "%" || s.startsWith("pour")) return "percent";
  if (s === "auto" || s.startsWith("automatique")) return "auto";
  return "eur";
}

function parseStatus(v: string): BundleFormData["status"] {
  const s = v.trim().toUpperCase();
  if (s === "ACTIVE" || s === "ACTIF") return "ACTIVE";
  if (s === "ARCHIVED" || s === "ARCHIVÉ" || s === "ARCHIVE") return "ARCHIVED";
  return "DRAFT";
}

/**
 * Importe des bundles depuis un CSV.
 * Lignes avec bundle_id connu : mise à jour. Sans bundle_id : création (regroupées par titre_pack).
 * dryRun = true : vérifie seulement, n'enregistre rien.
 */
export async function importBundles(admin: Admin, shop: string, rows: CsvRow[], dryRun: boolean) {
  // Regroupe les lignes par bundle
  const groups = new Map<string, CsvRow[]>();
  for (const row of rows) {
    if (!row.titre_pack && !row.bundle_id) continue;
    const key = row.bundle_id ? `id:${row.bundle_id}` : `titre:${row.titre_pack.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }

  // Produits utilisés : titre + variantes actuelles
  const splitIds = (v: string) => v.split("|").map((x) => x.trim()).filter(Boolean).map(toProductGid);
  const productIds = [...new Set(rows.filter((r) => r.produit_id).flatMap((r) => splitIds(r.produit_id)))];
  const products = new Map<string, { title: string; variants: ComponentVariant[] }>();
  for (let i = 0; i < productIds.length; i += 250) {
    const response = await admin.graphql(
      `#graphql
      query ImportProducts($ids: [ID!]!) {
        nodes(ids: $ids) {
          ... on Product { id title variants(first: 250) { nodes { id title price } } }
        }
      }`,
      { variables: { ids: productIds.slice(i, i + 250) } },
    );
    const json = (await response.json()) as {
      data?: { nodes: ({ id: string; title: string; variants: { nodes: ComponentVariant[] } } | null)[] };
    };
    for (const n of json.data?.nodes ?? []) {
      if (n && "id" in n) products.set(n.id, { title: n.title, variants: n.variants.nodes });
    }
  }

  const groupId = crypto.randomUUID();
  const results: ImportResult[] = [];

  for (const [key, groupRows] of groups) {
    const first = groupRows[0];
    const errors: string[] = [];
    const bundleId = first.bundle_id ? Number(first.bundle_id) : null;
    const existing = bundleId ? await prisma.bundle.findFirst({ where: { id: bundleId, shop } }) : null;
    if (bundleId && !existing) errors.push(`bundle_id ${bundleId} introuvable (laisse la colonne vide pour créer un nouveau bundle).`);

    const base = existing ? (await loadBundleForm(admin, shop, existing.id))?.form : null;
    const components = groupRows.map((row) => {
      const ids = splitIds(row.produit_id ?? "");
      // Plusieurs produits : « choix au client » (le client choisit UN produit parmi eux).
      if (ids.length > 1) {
        const wanted = row.variantes_ids ? row.variantes_ids.split("|").map((v) => toVariantGid(v)) : null;
        const variants: ComponentVariant[] = [];
        for (const id of ids) {
          const product = products.get(id);
          if (!product) {
            errors.push(`Produit introuvable : ${id.split("/").pop()} (choix « ${row.produit || "sans nom"} »).`);
            continue;
          }
          const list = wanted ? product.variants.filter((v) => wanted.includes(v.id)) : product.variants.slice(0, 1);
          for (const v of list) {
            variants.push({
              id: v.id,
              title: choiceVariantTitle(product.title, v.title),
              price: String(v.price),
              productId: id,
              productTitle: product.title,
            });
          }
        }
        if (variants.length === 0) errors.push(`Aucun produit valide pour le choix « ${row.produit} ».`);
        return {
          productId: variants[0]?.productId ?? ids[0],
          productTitle: row.produit || "Au choix",
          quantity: Math.max(1, Math.floor(Number(row.quantite) || 1)),
          variants,
          value: row.part ?? "",
          choice: true,
          locked: base?.components.find((c) => c.choice && c.productTitle === row.produit)?.locked ?? false,
        };
      }
      const productId = toProductGid(row.produit_id);
      const product = products.get(productId);
      if (!product) {
        errors.push(`Produit introuvable : ${row.produit_id} (${row.produit || "sans nom"}).`);
        return null;
      }
      const wanted = row.variantes_ids
        ? row.variantes_ids.split("|").map((v) => toVariantGid(v))
        : product.variants.map((v) => v.id);
      const variants = product.variants.filter((v) => wanted.includes(v.id));
      if (variants.length === 0) errors.push(`Aucune variante valide pour « ${product.title} ».`);
      return {
        productId,
        productTitle: product.title,
        quantity: Math.max(1, Math.floor(Number(row.quantite) || 1)),
        variants: variants.map((v) => ({ id: v.id, title: v.title, price: String(v.price) })),
        value: row.part ?? "",
        locked: base?.components.find((c) => !c.choice && c.productId === productId)?.locked ?? false,
      };
    });

    const form: BundleFormData = {
      title: first.titre_pack || base?.title || "",
      descriptionHtml: base?.descriptionHtml ?? "",
      status: first.statut ? parseStatus(first.statut) : (base?.status ?? "DRAFT"),
      tags: first.tags || base?.tags || "",
      sku: first.sku || base?.sku || "",
      price: first.prix_pack,
      compareAtPrice: first.prix_barre ?? "",
      priceMode: parseMode(first.mode_repartition || base?.priceMode || "eur"),
      includeNewVariants: !/^(non|no|false|0)$/i.test(first.nouvelles_variantes || "oui"),
      components: components.filter((c): c is NonNullable<typeof c> => !!c),
    };

    if (errors.length === 0) errors.push(...validateBundle(form).errors);

    if (errors.length === 0 && !dryRun) {
      try {
        const result = await saveBundle(admin, shop, form, existing?.id ?? null, {
          groupId,
          label: "Import CSV",
        });
        if (!result.ok) errors.push(...result.errors);
      } catch (error) {
        errors.push((error as Error).message);
      }
    }

    results.push({
      key,
      title: form.title || "(sans titre)",
      action: existing ? "update" : "create",
      ok: errors.length === 0,
      errors,
    });
  }

  return results;
}
