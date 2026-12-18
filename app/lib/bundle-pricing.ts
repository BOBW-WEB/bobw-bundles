// Calculs de prix et de variantes du bundle.
// Ce fichier est utilisé à la fois par l'écran (navigateur) et par le serveur.

export type PriceMode = "auto" | "eur" | "percent";

export type ComponentVariant = {
  id: string; // gid://shopify/ProductVariant/...
  title: string;
  price: string; // prix unitaire de la variante, ex. "25.00"
  /** « Choix au client » : produit d'origine de la variante (les variantes viennent de plusieurs produits). */
  productId?: string;
  productTitle?: string;
};

export type ComponentInput = {
  productId: string;
  productTitle: string;
  quantity: number;
  variants: ComponentVariant[];
  // En mode "eur" : montant en euros pour ce composant (quantité incluse).
  // En mode "percent" : pourcentage du prix du pack.
  value: string;
  /** Image du produit (affichage seulement, pas enregistrée). */
  imageUrl?: string | null;
  /**
   * Mode € : montant verrouillé. Quand le prix du pack change,
   * ce montant ne bouge pas et les autres produits s'ajustent.
   */
  locked?: boolean;
  /**
   * « Choix au client » : le client choisit UN produit parmi plusieurs (ex. vinyle au choix).
   * productTitle = nom du choix, variants = toutes les possibilités (de produits différents),
   * productId = premier produit du choix.
   */
  choice?: boolean;
};

/** Tous les produits Shopify d'un composant (plusieurs pour un « choix au client »). */
export function componentProductIds(c: { productId: string; choice?: boolean; variants: ComponentVariant[] }) {
  if (!c.choice) return [c.productId];
  return [...new Set(c.variants.map((v) => v.productId ?? c.productId))];
}

/** Nom d'une possibilité d'un « choix au client » : « Produit » ou « Produit / Variante ». */
export function choiceVariantTitle(productTitle: string, variantTitle: string) {
  return !variantTitle || variantTitle === "Default Title" ? productTitle : `${productTitle} / ${variantTitle}`;
}

/** Valeur stockée en base pour retrouver un choix par produit : ",id1,id2,". */
export function productIdsKey(ids: string[]) {
  return ids.length ? `,${ids.join(",")},` : "";
}

/** "12,50" ou "12.50" -> 1250 centimes. Renvoie NaN si invalide. */
export function toCents(value: string | number | null | undefined): number {
  if (value === null || value === undefined) return NaN;
  const text = String(value).replace(",", ".").trim();
  if (text === "" || !/^-?\d+(\.\d+)?$/.test(text)) return NaN;
  return Math.round(Number(text) * 100);
}

export function centsToString(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** "12,5" -> 12.5 (pour les pourcentages). */
export function toNumber(value: string | null | undefined): number {
  if (value === null || value === undefined) return NaN;
  const text = String(value).replace(",", ".").trim();
  if (text === "" || !/^-?\d+(\.\d+)?$/.test(text)) return NaN;
  return Number(text);
}

export type AllocationResult = {
  /** Montant en centimes pour chaque composant (quantité incluse). */
  amounts: number[];
  /** Reste à répartir : en centimes (mode eur/auto) ou en % (mode percent). */
  remaining: number;
  /** Vrai si la répartition correspond exactement au prix du pack. */
  ok: boolean;
  error?: string;
};

/**
 * Calcule la part de chaque composant.
 * - auto : au prorata du prix des composants (prix de la 1re variante × quantité)
 * - eur : montants saisis à la main
 * - percent : pourcentages saisis, convertis en euros ; l'arrondi va sur le dernier composant
 */
export function computeAllocation(
  mode: PriceMode,
  packPriceCents: number,
  components: ComponentInput[],
): AllocationResult {
  const n = components.length;
  if (n === 0) {
    return { amounts: [], remaining: 0, ok: false, error: "Ajoute au moins un produit." };
  }
  if (!Number.isFinite(packPriceCents) || packPriceCents <= 0) {
    return { amounts: [], remaining: 0, ok: false, error: "Le prix du pack est invalide." };
  }

  if (mode === "eur") {
    const amounts = components.map((c) => toCents(c.value));
    if (amounts.some((a) => !Number.isFinite(a) || a < 0)) {
      return { amounts, remaining: NaN, ok: false, error: "Un montant est vide ou invalide." };
    }
    const remaining = packPriceCents - amounts.reduce((s, a) => s + a, 0);
    if (remaining !== 0) {
      return {
        amounts,
        remaining,
        ok: false,
        error: "Le total des composants doit être égal au prix du pack.",
      };
    }
    const unitError = unitPriceError(components, amounts);
    return { amounts, remaining, ok: !unitError, error: unitError };
  }

  let weights: number[];
  if (mode === "percent") {
    weights = components.map((c) => toNumber(c.value));
    if (weights.some((w) => !Number.isFinite(w) || w < 0)) {
      return { amounts: [], remaining: NaN, ok: false, error: "Un pourcentage est vide ou invalide." };
    }
    const total = weights.reduce((s, w) => s + w, 0);
    const remaining = Math.round((100 - total) * 100) / 100;
    if (remaining !== 0) {
      return {
        amounts: splitByWeights(packPriceCents, weights, components.map((c) => c.quantity)),
        remaining,
        ok: false,
        error: "Le total des pourcentages doit faire 100 %.",
      };
    }
  } else {
    // auto
    weights = components.map((c) => {
      const unit = toCents(c.variants[0]?.price ?? "0");
      return (Number.isFinite(unit) ? unit : 0) * Math.max(1, c.quantity);
    });
    if (weights.every((w) => w === 0)) weights = components.map(() => 1);
  }

  const amounts = splitByWeights(packPriceCents, weights, components.map((c) => c.quantity));
  const unitError = unitPriceError(components, amounts);
  return { amounts, remaining: 0, ok: !unitError, error: unitError };
}

/**
 * Répartit un montant selon des poids.
 * Chaque part est un multiple de la quantité du composant (prix unitaire au centime près).
 * L'arrondi va sur le dernier composant de quantité 1 (sinon sur le dernier).
 */
export function splitByWeights(totalCents: number, weights: number[], quantities?: number[]): number[] {
  const qty = (i: number) => Math.max(1, quantities?.[i] ?? 1);
  const sum = weights.reduce((s, w) => s + w, 0);
  if (sum <= 0) return weights.map(() => 0);
  const remainderIndex = remainderComponentIndex(weights.map((_, i) => qty(i)));
  const amounts = weights.map((w, i) =>
    i === remainderIndex ? 0 : Math.floor((totalCents * w) / sum / qty(i)) * qty(i),
  );
  amounts[remainderIndex] = totalCents - amounts.reduce((s, a) => s + a, 0);
  return amounts;
}

/**
 * Répartit un nouveau prix en gardant les montants verrouillés.
 * Les produits non verrouillés se partagent le reste selon `weights`
 * (par défaut : leurs montants actuels).
 * Renvoie null si c'est impossible (montants verrouillés plus grands que le prix,
 * ou tout est verrouillé et le total ne tombe pas juste).
 */
export function splitKeepingLocked(
  totalCents: number,
  amounts: number[],
  locked: boolean[],
  quantities: number[],
  weights?: number[],
): number[] | null {
  const lockedSum = amounts.reduce((s, a, i) => s + (locked[i] ? Math.max(0, a || 0) : 0), 0);
  const free = amounts.map((_, i) => i).filter((i) => !locked[i]);
  if (free.length === 0) return lockedSum === totalCents ? [...amounts] : null;
  const rest = totalCents - lockedSum;
  if (rest < 0) return null;
  let w = free.map((i) => {
    const x = weights ? weights[i] : amounts[i];
    return Number.isFinite(x) && x > 0 ? x : 0;
  });
  if (w.every((x) => x === 0)) w = free.map(() => 1);
  const parts = splitByWeights(rest, w, free.map((i) => quantities[i]));
  const out = [...amounts];
  free.forEach((i, k) => (out[i] = parts[k]));
  return out;
}

/** Composant qui reçoit l'arrondi : le dernier de quantité 1, sinon le dernier. */
export function remainderComponentIndex(quantities: number[]): number {
  for (let i = quantities.length - 1; i >= 0; i--) if (quantities[i] === 1) return i;
  return quantities.length - 1;
}

/** Vérifie que chaque part se divise par la quantité (prix unitaire au centime près). */
function unitPriceError(components: ComponentInput[], amounts: number[]): string | undefined {
  const bad = components.findIndex((c, i) => amounts[i] % Math.max(1, c.quantity) !== 0);
  if (bad === -1) return undefined;
  const c = components[bad];
  return `La part de « ${c.productTitle} » (${centsToString(amounts[bad])} €) doit pouvoir se diviser par sa quantité (${c.quantity}) au centime près.`;
}

export type PackOption = { name: string; values: string[] };
export type PackVariant = {
  /** Clé stable "Option:Valeur|Option:Valeur" pour retrouver la variante existante. */
  key: string;
  optionValues: { optionName: string; name: string }[];
  /** Variante choisie pour chaque composant (même ordre que les composants). */
  picks: ComponentVariant[];
};

export const MAX_OPTIONS = 3; // limite Shopify
export const MAX_VARIANTS = 2048; // limite Shopify par produit

/**
 * Génère les options et variantes du pack.
 * Chaque composant qui a plusieurs variantes choisies devient une option du pack
 * (ex. "T-shirt : S / M / L"). Les variantes du pack sont toutes les combinaisons.
 */
export function buildPackVariants(components: ComponentInput[]): {
  options: PackOption[];
  variants: PackVariant[];
  error?: string;
} {
  const multi = components
    .map((c, index) => ({ c, index }))
    .filter(({ c }) => c.variants.length > 1);

  if (multi.length > MAX_OPTIONS) {
    return {
      options: [],
      variants: [],
      error: `Shopify accepte au maximum ${MAX_OPTIONS} options : au plus ${MAX_OPTIONS} produits peuvent avoir plusieurs variantes.`,
    };
  }

  // Noms d'options uniques (deux composants peuvent avoir le même titre).
  const usedNames = new Set<string>();
  const optionNames = multi.map(({ c }) => {
    let name = c.productTitle.slice(0, 240) || "Option";
    let i = 2;
    while (usedNames.has(name)) name = `${c.productTitle} (${i++})`;
    usedNames.add(name);
    return name;
  });

  if (multi.length === 0) {
    return {
      options: [{ name: "Title", values: ["Default Title"] }],
      variants: [
        {
          key: "Title:Default Title",
          optionValues: [{ optionName: "Title", name: "Default Title" }],
          picks: components.map((c) => c.variants[0]),
        },
      ],
    };
  }

  const options: PackOption[] = multi.map(({ c }, i) => ({
    name: optionNames[i],
    values: c.variants.map((v) => v.title),
  }));

  const count = multi.reduce((n, { c }) => n * c.variants.length, 1);
  if (count > MAX_VARIANTS) {
    return {
      options,
      variants: [],
      error: `Ce bundle donnerait ${count} variantes, Shopify en accepte ${MAX_VARIANTS} maximum.`,
    };
  }

  let combos: number[][] = [[]];
  for (const { c } of multi) {
    const next: number[][] = [];
    for (const combo of combos) {
      for (let v = 0; v < c.variants.length; v++) next.push([...combo, v]);
    }
    combos = next;
  }

  const variants = combos.map((combo) => {
    const optionValues = combo.map((v, i) => ({
      optionName: optionNames[i],
      name: multi[i].c.variants[v].title,
    }));
    const picks = components.map((c, index) => {
      const m = multi.findIndex((x) => x.index === index);
      return m === -1 ? c.variants[0] : c.variants[combo[m]];
    });
    return {
      key: optionValues.map((o) => `${o.optionName}:${o.name}`).join("|"),
      optionValues,
      picks,
    };
  });

  return { options, variants };
}

/** Contenu du metafield lu par la fonction Cart Transform (sur chaque variante du pack). */
export type BundleMetafield = {
  v: 1;
  /** Prix du pack en centimes au moment de l'enregistrement. */
  price: number;
  components: { id: string; qty: number; amount: number }[];
};

/**
 * Nouveau prix du pack : recalcule les parts saisies.
 * - mode € : au prorata des anciennes parts (les montants verrouillés ne bougent pas)
 * - mode % et auto : rien à changer (les % / le prorata s'appliquent au nouveau prix)
 */
export function rescaleComponents(
  mode: PriceMode,
  components: ComponentInput[],
  newPriceCents: number,
): ComponentInput[] {
  if (mode !== "eur") return components;
  const weights = components.map((c) => {
    const cents = toCents(c.value);
    return Number.isFinite(cents) && cents > 0 ? cents : 0;
  });
  // Montants verrouillés gardés, les autres s'ajustent.
  if (components.some((c) => c.locked)) {
    const kept = splitKeepingLocked(
      newPriceCents,
      weights,
      components.map((c) => !!c.locked),
      components.map((c) => c.quantity),
    );
    if (kept) return components.map((c, i) => ({ ...c, value: centsToString(kept[i]) }));
    // Impossible de garder les verrous (prix trop bas) : tout au prorata.
  }
  const amounts = splitByWeights(
    newPriceCents,
    weights.every((w) => w === 0) ? components.map(() => 1) : weights,
    components.map((c) => c.quantity),
  );
  return components.map((c, i) => ({ ...c, value: centsToString(amounts[i]) }));
}

/** Prix « normal » : ce que coûteraient les produits achetés séparément (1re variante × quantité). */
export function normalPriceCents(components: { quantity: number; variants: ComponentVariant[] }[]): number {
  return components.reduce((sum, c) => {
    const unit = toCents(c.variants[0]?.price ?? "0");
    return sum + (Number.isFinite(unit) ? unit : 0) * Math.max(1, c.quantity);
  }, 0);
}

/** Format français : 1234 -> "12,34 €". */
export function formatEuros(cents: number): string {
  if (!Number.isFinite(cents)) return "—";
  return `${(cents / 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
}
