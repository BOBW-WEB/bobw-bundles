// BOBW BUNDLES : découpe chaque pack du panier en ses produits,
// avec le prix choisi pour chaque produit dans l'app.
import type {
  CartTransformRunInput,
  CartTransformRunResult,
} from "../generated/api";

const NO_CHANGES: CartTransformRunResult = {
  operations: [],
};

// Contenu du metafield "bundle" écrit par l'app (voir app/lib/bundle-pricing.ts).
type BundleConfig = {
  v: 1;
  price: number; // prix du pack en centimes à l'enregistrement
  components: { id: string; qty: number; amount: number }[]; // amount en centimes, quantité incluse
};

function isBundleConfig(value: unknown): value is BundleConfig {
  const v = value as BundleConfig;
  return (
    !!v &&
    typeof v.price === "number" &&
    v.price > 0 &&
    Array.isArray(v.components) &&
    v.components.length > 0 &&
    v.components.every(
      (c) => typeof c.id === "string" && c.qty >= 1 && typeof c.amount === "number",
    )
  );
}

export function cartTransformRun(input: CartTransformRunInput): CartTransformRunResult {
  const operations: CartTransformRunResult["operations"] = [];

  for (const line of input.cart.lines) {
    if (line.merchandise.__typename !== "ProductVariant") continue;
    const config = line.merchandise.bundle?.jsonValue;
    if (!isBundleConfig(config)) continue;

    // Prix réel d'un pack dans le panier (déjà dans la devise du client).
    // On répartit ce prix selon les parts enregistrées : ça marche aussi
    // en multi-devise et si le prix du pack a changé entre-temps.
    const lineCents = Math.round(Number(line.cost.amountPerQuantity.amount) * 100);
    const components = config.components;

    // L'arrondi va sur le dernier produit de quantité 1 (comme dans l'app).
    let remainderIndex = components.length - 1;
    for (let i = components.length - 1; i >= 0; i--) {
      if (components[i].qty === 1) {
        remainderIndex = i;
        break;
      }
    }

    // Prix unitaire de chaque produit, en centimes.
    const unitCents = components.map((component, index) =>
      index === remainderIndex
        ? 0
        : Math.round((lineCents * component.amount) / config.price / component.qty),
    );
    const used = unitCents.reduce((sum, unit, i) => sum + unit * components[i].qty, 0);
    const remainderQty = components[remainderIndex].qty;
    unitCents[remainderIndex] = Math.max(0, Math.round((lineCents - used) / remainderQty));

    const expandedCartItems = components.map((component, index) => ({
      merchandiseId: component.id,
      quantity: component.qty,
      price: {
        adjustment: {
          fixedPricePerUnit: { amount: (unitCents[index] / 100).toFixed(2) },
        },
      },
    }));

    operations.push({
      lineExpand: {
        cartLineId: line.id,
        expandedCartItems,
      },
    });
  }

  return operations.length > 0 ? { operations } : NO_CHANGES;
}
