// Phase 4 : rapports de ventes par bundle et par produit composant.
// Au panier, chaque pack est remplacé par ses produits ; dans la commande, ces lignes
// sont regroupées sous le pack (lineItemGroup). On additionne donc ligne par ligne.
import type { AdminApiContext } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";

type Admin = AdminApiContext;

type OrderNode = {
  id: string;
  lineItems: {
    nodes: {
      quantity: number;
      title: string;
      product: { id: string } | null;
      discountedTotalSet: { shopMoney: { amount: string } };
      lineItemGroup: { id: string; title: string; productId: string | null; quantity: number } | null;
    }[];
  };
};

export type BundleReport = {
  productId: string;
  bundleId: number | null;
  title: string;
  packsSold: number;
  orders: number;
  revenueCents: number;
  components: { productId: string; title: string; units: number; revenueCents: number }[];
};

export async function salesReport(admin: Admin, shop: string, days: number) {
  const since = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const bundles = await prisma.bundle.findMany({ where: { shop } });
  const byProduct = new Map(bundles.map((b) => [b.productId, b]));

  const reports = new Map<string, BundleReport>();
  let cursor: string | null = null;
  let pages = 0;
  let truncated = false;

  do {
    const response = await admin.graphql(
      `#graphql
      query BundleSales($query: String!, $after: String) {
        orders(first: 100, after: $after, query: $query, sortKey: CREATED_AT, reverse: true) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id
            lineItems(first: 100) {
              nodes {
                quantity
                title
                product { id }
                discountedTotalSet { shopMoney { amount } }
                lineItemGroup { id title productId quantity }
              }
            }
          }
        }
      }`,
      { variables: { query: `created_at:>=${since}`, after: cursor } },
    );
    const json = (await response.json()) as {
      data?: { orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: OrderNode[] } };
      errors?: unknown;
    };
    if (!json.data) throw new Error(`Lecture des commandes impossible : ${JSON.stringify(json.errors)}`);

    for (const order of json.data.orders.nodes) {
      const seenGroups = new Set<string>();
      const seenOrderForPack = new Set<string>();
      for (const line of order.lineItems.nodes) {
        const group = line.lineItemGroup;
        if (!group?.productId) continue;
        const bundle = byProduct.get(group.productId);
        let report = reports.get(group.productId);
        if (!report) {
          report = {
            productId: group.productId,
            bundleId: bundle?.id ?? null,
            title: bundle?.title ?? group.title,
            packsSold: 0,
            orders: 0,
            revenueCents: 0,
            components: [],
          };
          reports.set(group.productId, report);
        }
        if (!seenGroups.has(group.id)) {
          seenGroups.add(group.id);
          report.packsSold += group.quantity;
        }
        if (!seenOrderForPack.has(group.productId)) {
          seenOrderForPack.add(group.productId);
          report.orders += 1;
        }
        const cents = Math.round(Number(line.discountedTotalSet.shopMoney.amount) * 100);
        report.revenueCents += cents;
        const pid = line.product?.id ?? line.title;
        let comp = report.components.find((c) => c.productId === pid);
        if (!comp) {
          comp = { productId: pid, title: line.title, units: 0, revenueCents: 0 };
          report.components.push(comp);
        }
        comp.units += line.quantity;
        comp.revenueCents += cents;
      }
    }

    const info = json.data.orders.pageInfo;
    cursor = info.hasNextPage ? info.endCursor : null;
    pages++;
    if (cursor && pages >= 10) {
      truncated = true;
      cursor = null;
    }
  } while (cursor);

  const list = [...reports.values()].sort((a, b) => b.revenueCents - a.revenueCents);
  list.forEach((r) => r.components.sort((a, b) => b.revenueCents - a.revenueCents));

  // Totaux par produit, tous bundles confondus
  const products = new Map<string, { title: string; units: number; revenueCents: number; bundles: number }>();
  for (const r of list) {
    for (const c of r.components) {
      const p = products.get(c.productId) ?? { title: c.title, units: 0, revenueCents: 0, bundles: 0 };
      p.units += c.units;
      p.revenueCents += c.revenueCents;
      p.bundles += 1;
      products.set(c.productId, p);
    }
  }

  return {
    since,
    truncated,
    bundles: list,
    products: [...products.entries()]
      .map(([productId, p]) => ({ productId, ...p }))
      .sort((a, b) => b.revenueCents - a.revenueCents),
    totals: {
      packs: list.reduce((s, r) => s + r.packsSold, 0),
      revenueCents: list.reduce((s, r) => s + r.revenueCents, 0),
      orders: list.reduce((s, r) => s + r.orders, 0),
    },
  };
}
