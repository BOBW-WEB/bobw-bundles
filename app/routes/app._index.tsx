// Liste des bundles : recherche, filtres, tri, édition rapide, actions groupées, historique.
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
  ShouldRevalidateFunction,
} from "react-router";
import { useFetcher, useLoaderData, useSearchParams } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  ensureCartTransform,
  getHistory,
  getLastAction,
  listBundles,
  quickUpdateBundles,
  undoLastAction,
  type QuickChange,
} from "../models/bundle.server";
import { getCatalogFilters } from "../models/catalog.server";
import { Check, Field, sanitizeDecimal } from "../components/Field";
import { formatEuros, toCents } from "../lib/bundle-pricing";
import { ShareDot } from "../components/ShareBar";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [bundles, cartTransform, catalog] = await Promise.all([
    listBundles(admin, session.shop),
    ensureCartTransform(admin),
    getCatalogFilters(admin),
  ]);
  const [lastAction, history] = await Promise.all([
    getLastAction(session.shop),
    getHistory(session.shop),
  ]);
  return { bundles, cartTransform, lastAction, history, collections: catalog.collections };
};

// Changer un filtre ne recharge pas les données (tout est filtré dans le navigateur).
export const shouldRevalidate: ShouldRevalidateFunction = ({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}) => {
  if (!formMethod && currentUrl.pathname === nextUrl.pathname) return false;
  return defaultShouldRevalidate;
};

type ActionBody =
  | { intent: "quick"; items: { id: number; change: QuickChange }[] }
  | { intent: "bulk"; ids: number[]; change: QuickChange; label: string }
  | { intent: "undo" };

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const body = (await request.json()) as ActionBody;

  if (body.intent === "undo") {
    const result = await undoLastAction(admin, session.shop);
    return { intent: "undo", ...result, results: [] };
  }
  if (body.intent === "quick") {
    const results = await quickUpdateBundles(
      admin,
      session.shop,
      body.items,
      `Édition rapide (${body.items.length} bundle${body.items.length > 1 ? "s" : ""})`,
    );
    return { intent: "quick", ok: results.every((r) => r.ok), results, errors: [] };
  }
  const results = await quickUpdateBundles(
    admin,
    session.shop,
    body.ids.map((id) => ({ id, change: body.change })),
    body.label,
  );
  return { intent: "bulk", ok: results.every((r) => r.ok), results, errors: [] };
};

type ActionResult = {
  intent: string;
  ok: boolean;
  label?: string;
  errors: string[];
  results: { id: number; title: string; ok: boolean; errors: string[] }[];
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

type BulkKind =
  | "price-set"
  | "price-percent"
  | "status"
  | "tags-add"
  | "tags-remove"
  | "component-add"
  | "component-replace";

type PickedProduct = {
  productId: string;
  productTitle: string;
  variants: { id: string; title: string; price: string }[];
};

type Draft = { title: string; price: string; status: string };

export default function BundleList() {
  const { bundles, cartTransform, lastAction, history, collections } = useLoaderData<typeof loader>();
  const shopify = useAppBridge();
  const fetcher = useFetcher<ActionResult>();
  const isBusy = fetcher.state !== "idle";

  // Filtres gardés dans l'adresse : ils sont conservés au retour d'un bundle.
  const [searchParams, setSearchParams] = useSearchParams();
  const search = searchParams.get("q") ?? "";
  const status = searchParams.get("status") ?? "all";
  const sort = searchParams.get("sort") ?? "recent";
  const collection = searchParams.get("col") ?? "";

  // Filtre par collection : on charge les produits de la collection choisie.
  // Un bundle correspond si le pack OU un de ses produits est dans la collection.
  const collectionFetcher = useFetcher<{ id: string | null; productIds: string[] }>();
  const requestedCollection = useRef("");
  useEffect(() => {
    if (!collection || requestedCollection.current === collection) return;
    requestedCollection.current = collection;
    collectionFetcher.load(`/app/api/collection-products?id=${encodeURIComponent(collection)}`);
  }, [collection, collectionFetcher]);
  const collectionProducts = useMemo(
    () =>
      collection && collectionFetcher.data?.id === collection
        ? new Set(collectionFetcher.data.productIds)
        : null,
    [collection, collectionFetcher.data],
  );
  const collectionLoading = !!collection && !collectionProducts;
  const setParam = (key: string, value: string, empty: string) => {
    const next = new URLSearchParams(searchParams);
    if (value && value !== empty) next.set(key, value);
    else next.delete(key);
    setSearchParams(next, { replace: true, preventScrollReset: true });
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = bundles.filter((b) => {
      if (status !== "all" && b.status !== status) return false;
      if (collection) {
        if (!collectionProducts) return false;
        const inCollection =
          collectionProducts.has(b.productId) ||
          b.components.some((c) => collectionProducts.has(c.productId));
        if (!inCollection) return false;
      }
      if (!q) return true;
      return (
        b.title.toLowerCase().includes(q) ||
        b.components.some((c) => c.title.toLowerCase().includes(q))
      );
    });
    const sorted = [...list];
    if (sort === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, "fr"));
    if (sort === "price-asc") sorted.sort((a, b) => Number(a.price) - Number(b.price));
    if (sort === "price-desc") sorted.sort((a, b) => Number(b.price) - Number(a.price));
    return sorted;
  }, [bundles, search, status, sort, collection, collectionProducts]);

  // Mémorise l'ordre affiché pour Précédent / Suivant dans l'écran du bundle.
  useEffect(() => {
    sessionStorage.setItem("bobw.order", JSON.stringify(filtered.map((b) => b.id)));
    sessionStorage.setItem("bobw.listSearch", searchParams.toString() ? `?${searchParams}` : "");
  }, [filtered, searchParams]);

  // Retour à la même position de défilement.
  useEffect(() => {
    const y = Number(sessionStorage.getItem("bobw.listScroll") ?? 0);
    if (y) window.scrollTo(0, y);
    const save = () => sessionStorage.setItem("bobw.listScroll", String(window.scrollY));
    window.addEventListener("scroll", save, { passive: true });
    return () => window.removeEventListener("scroll", save);
  }, []);

  // ---------- Sélection ----------
  const [hideCartWarning, setHideCartWarning] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);
  const visibleIds = filtered.map((b) => b.id);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
  const toggle = (id: number, on: boolean) =>
    setSelected((s) => (on ? [...new Set([...s, id])] : s.filter((x) => x !== id)));

  // ---------- Édition rapide ----------
  const [quickMode, setQuickMode] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const draftOf = (b: (typeof bundles)[number]): Draft =>
    drafts[b.id] ?? { title: b.title, price: b.price, status: b.status };
  const setDraft = (b: (typeof bundles)[number], patch: Partial<Draft>) =>
    setDrafts((d) => ({ ...d, [b.id]: { ...draftOf(b), ...patch } }));
  const changedItems = bundles
    .filter((b) => drafts[b.id])
    .map((b) => {
      const d = drafts[b.id];
      const change: QuickChange = {};
      if (d.title.trim() && d.title.trim() !== b.title) change.title = d.title.trim();
      if (toCents(d.price) !== toCents(b.price)) change.price = { mode: "set", value: d.price };
      if (d.status !== b.status) change.status = d.status as QuickChange["status"];
      return { id: b.id, change };
    })
    .filter((item) => Object.keys(item.change).length > 0);

  const saveQuick = () => {
    if (changedItems.length === 0) return;
    fetcher.submit({ intent: "quick", items: changedItems } as unknown as Record<string, never>, {
      method: "POST",
      encType: "application/json",
    });
  };

  // ---------- Actions groupées ----------
  const [bulkKind, setBulkKind] = useState<BulkKind>("price-percent");
  const [bulkValue, setBulkValue] = useState("");
  // Ajouter / remplacer un produit
  const [picked, setPicked] = useState<PickedProduct | null>(null);
  const [addQty, setAddQty] = useState("1");
  const [increasePrice, setIncreasePrice] = useState(true);
  const [replaceFrom, setReplaceFrom] = useState("");

  // Produits présents dans les bundles sélectionnés (pour « remplacer »).
  const selectedComponents = useMemo(() => {
    const map = new Map<string, string>();
    bundles
      .filter((b) => selected.includes(b.id))
      .forEach((b) => b.components.forEach((c) => map.set(c.productId, c.title)));
    return [...map.entries()].map(([productId, title]) => ({ productId, title }));
  }, [bundles, selected]);

  const pickProduct = async () => {
    const result = await shopify.resourcePicker({
      type: "product",
      action: "select",
      multiple: false,
      filter: { variants: true },
    });
    const p = result?.[0];
    if (!p) return;
    setPicked({
      productId: p.id,
      productTitle: p.title,
      variants: (p.variants ?? [])
        .filter((v) => v.id)
        .map((v) => ({ id: v.id as string, title: v.title || "Default Title", price: String(v.price ?? "0") })),
    });
  };
  const applyBulk = () => {
    if (selected.length === 0) return;
    let change: QuickChange;
    let label: string;
    const n = `${selected.length} bundle${selected.length > 1 ? "s" : ""}`;
    const tags = bulkValue.split(",").map((t) => t.trim()).filter(Boolean);
    switch (bulkKind) {
      case "price-set":
        change = { price: { mode: "set", value: bulkValue } };
        label = `Prix fixé à ${bulkValue} € (${n})`;
        break;
      case "price-percent":
        change = { price: { mode: "percent", value: bulkValue } };
        label = `Prix ${bulkValue.startsWith("-") ? "" : "+"}${bulkValue} % (${n})`;
        break;
      case "status":
        change = { status: (bulkValue || "ACTIVE") as QuickChange["status"] };
        label = `Statut « ${STATUS_LABEL[bulkValue || "ACTIVE"]?.label} » (${n})`;
        break;
      case "tags-add":
        change = { addTags: tags };
        label = `Tags ajoutés : ${tags.join(", ")} (${n})`;
        break;
      case "tags-remove":
        change = { removeTags: tags };
        label = `Tags retirés : ${tags.join(", ")} (${n})`;
        break;
      case "component-add":
        if (!picked) return;
        change = {
          addComponent: {
            ...picked,
            quantity: Math.max(1, Math.floor(Number(addQty) || 1)),
            amount: bulkValue || "0",
            increasePrice,
          },
        };
        label = `Produit ajouté : ${picked.productTitle} (${n})`;
        break;
      case "component-replace": {
        if (!picked || !replaceFrom) return;
        const fromTitle = selectedComponents.find((c) => c.productId === replaceFrom)?.title ?? "";
        change = { replaceComponent: { fromProductId: replaceFrom, ...picked } };
        label = `« ${fromTitle} » remplacé par « ${picked.productTitle} » (${n})`;
        break;
      }
    }
    fetcher.submit(
      { intent: "bulk", ids: selected, change, label } as unknown as Record<string, never>,
      { method: "POST", encType: "application/json" },
    );
  };
  const bulkValueOk =
    bulkKind === "status" ||
    (bulkKind === "price-set" && toCents(bulkValue) > 0) ||
    (bulkKind === "price-percent" && /^-?\d+([.,]\d+)?$/.test(bulkValue.trim())) ||
    (bulkKind.startsWith("tags") && bulkValue.trim() !== "") ||
    (bulkKind === "component-add" && !!picked) ||
    (bulkKind === "component-replace" && !!picked && !!replaceFrom && replaceFrom !== picked.productId);

  const undo = () =>
    fetcher.submit({ intent: "undo" } as unknown as Record<string, never>, {
      method: "POST",
      encType: "application/json",
    });

  // Résultat d'une action.
  const failures = fetcher.data?.results?.filter((r) => !r.ok) ?? [];
  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data) return;
    const d = fetcher.data;
    if (d.intent === "undo") {
      shopify.toast.show(d.ok ? `Annulé : ${d.label}` : "Annulation incomplète", { isError: !d.ok });
      return;
    }
    const okCount = d.results.filter((r) => r.ok).length;
    shopify.toast.show(`${okCount} bundle${okCount > 1 ? "s" : ""} mis à jour`, {
      isError: okCount === 0,
    });
    if (d.intent === "quick") {
      setDrafts({});
      setQuickMode(false);
    }
    if (d.intent === "bulk") {
      setSelected([]);
      setBulkValue("");
      setPicked(null);
      setReplaceFrom("");
    }
  }, [fetcher.state, fetcher.data, shopify]);

  const fmtDate = (iso: string) =>
    new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <s-page heading="Bundles">
      <s-button slot="primary-action" variant="primary" href="/app/bundles/new">
        Créer un bundle
      </s-button>

      {!cartTransform.active && !hideCartWarning && (
        <s-box paddingBlockEnd="base">
          <s-banner tone="warning" dismissible onDismiss={() => setHideCartWarning(true)}>
            Le prix par produit au panier n’est pas encore actif sur cette boutique (il faut Shopify
            Plus pour une app personnalisée, ou la distribution publique). Les bundles s’enregistrent
            normalement.
          </s-banner>
        </s-box>
      )}
      {(failures.length > 0 || (fetcher.data?.errors?.length ?? 0) > 0) && (
        <s-box paddingBlockEnd="base">
          <s-banner tone="critical" heading="Certaines modifications n’ont pas pu être faites">
            <s-unordered-list>
              {failures.map((f) => (
                <s-list-item key={f.id}>
                  {f.title} : {f.errors.join(" ")}
                </s-list-item>
              ))}
              {fetcher.data?.errors?.map((e) => <s-list-item key={e}>{e}</s-list-item>)}
            </s-unordered-list>
          </s-banner>
        </s-box>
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
        <>
          {/* ---------- Chiffres clés ---------- */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, marginBottom: 16 }}>
            <StatTile label="Bundles" value={bundles.length} />
            <StatTile label="Actifs" value={bundles.filter((b) => b.status === "ACTIVE").length} tone="success" />
            <StatTile
              label="Brouillons / archivés"
              value={bundles.filter((b) => b.status === "DRAFT" || b.status === "ARCHIVED").length}
            />
            <StatTile
              label="À vérifier"
              value={bundles.filter((b) => b.productMissing || b.alert || b.stock?.outOfStock).length}
              tone={bundles.some((b) => b.productMissing || b.alert) ? "critical" : undefined}
            />
          </div>

          {/* ---------- Barre d'actions groupées ---------- */}
          {selected.length > 0 && (
            <s-section>
              <s-stack direction="inline" gap="base" alignItems="end">
                <s-text type="strong">
                  {selected.length} sélectionné{selected.length > 1 ? "s" : ""}
                </s-text>
                <Field
                  tag="s-select"
                  label="Action groupée"
                  value={bulkKind}
                  onValue={(v) => {
                    setBulkKind(v as BulkKind);
                    setBulkValue(v === "status" ? "ACTIVE" : "");
                    setPicked(null);
                    setReplaceFrom("");
                  }}
                >
                  <s-option value="price-percent">Changer le prix en % (+ ou -)</s-option>
                  <s-option value="price-set">Fixer le prix (€)</s-option>
                  <s-option value="status">Changer le statut</s-option>
                  <s-option value="tags-add">Ajouter des tags</s-option>
                  <s-option value="tags-remove">Retirer des tags</s-option>
                  <s-option value="component-add">Ajouter un produit</s-option>
                  <s-option value="component-replace">Remplacer un produit</s-option>
                </Field>
                {bulkKind === "status" ? (
                  <Field tag="s-select" label="Nouveau statut" value={bulkValue || "ACTIVE"} onValue={setBulkValue}>
                    <s-option value="ACTIVE">Actif</s-option>
                    <s-option value="DRAFT">Brouillon</s-option>
                    <s-option value="ARCHIVED">Archivé</s-option>
                  </Field>
                ) : bulkKind === "price-percent" ? (
                  <Field
                    label="Variation"
                    suffix="%"
                    placeholder="ex. -10 ou 5"
                    value={bulkValue}
                    onValue={(v) => setBulkValue(v.replace(/[^\d.,-]/g, ""))}
                  />
                ) : bulkKind === "component-add" || bulkKind === "component-replace" ? (
                  <s-stack direction="inline" gap="base" alignItems="end">
                    {bulkKind === "component-replace" && (
                      <Field
                        tag="s-select"
                        label="Produit à remplacer"
                        value={replaceFrom}
                        onValue={setReplaceFrom}
                      >
                        <s-option value="">Choisir…</s-option>
                        {selectedComponents.map((c) => (
                          <s-option key={c.productId} value={c.productId}>
                            {c.title}
                          </s-option>
                        ))}
                      </Field>
                    )}
                    <s-button icon="product" onClick={pickProduct}>
                      {picked
                        ? `${picked.productTitle} (${picked.variants.length} var.)`
                        : bulkKind === "component-add"
                          ? "Choisir le produit à ajouter"
                          : "Choisir le nouveau produit"}
                    </s-button>
                    {bulkKind === "component-add" && (
                      <>
                        <Field
                          tag="s-number-field"
                          label="Quantité"
                          min={1}
                          step={1}
                          value={addQty}
                          onValue={setAddQty}
                        />
                        <Field
                          decimal
                          label="Part du prix (€)"
                          suffix="€"
                          placeholder="0,00"
                          value={bulkValue}
                          onValue={setBulkValue}
                        />
                        <Check
                          label="Augmenter le prix du pack de ce montant"
                          labelAccessibilityVisibility="visible"
                          checked={increasePrice}
                          onChecked={setIncreasePrice}
                        />
                      </>
                    )}
                  </s-stack>
                ) : bulkKind === "price-set" ? (
                  <Field decimal label="Nouveau prix" suffix="€" placeholder="0,00" value={bulkValue} onValue={setBulkValue} />
                ) : (
                  <Field
                    label="Tags"
                    placeholder="noel, promo"
                    value={bulkValue}
                    onValue={setBulkValue}
                  />
                )}
                <s-button
                  variant="primary"
                  onClick={applyBulk}
                  {...(!bulkValueOk || isBusy ? { disabled: true } : {})}
                  {...(isBusy ? { loading: true } : {})}
                >
                  Appliquer
                </s-button>
                <s-button variant="tertiary" onClick={() => setSelected([])}>
                  Tout désélectionner
                </s-button>
              </s-stack>
              <s-text color="subdued">
                {bulkKind === "component-add"
                  ? increasePrice
                    ? "Le prix de chaque pack augmente de la part du nouveau produit ; les autres parts ne bougent pas."
                    : "Le prix des packs ne change pas : les parts des autres produits baissent au prorata."
                  : bulkKind === "component-replace"
                    ? "Le nouveau produit reprend la quantité et la part du prix de l’ancien."
                    : "Quand le prix change, la part de chaque produit est recalculée au prorata (en mode %, les pourcentages sont gardés)."}
              </s-text>
            </s-section>
          )}

          <s-section padding="none">
            <s-table>
              <s-grid slot="filters" gridTemplateColumns="2fr 1fr 1fr 1fr auto" gap="small-200" alignItems="center">
                <Field
                  label="Rechercher"
                  labelAccessibilityVisibility="exclusive"
                  placeholder="Rechercher un bundle ou un produit contenu"
                  value={search}
                  onValue={(v) => setParam("q", v, "")}
                />
                <Field
                  tag="s-select"
                  label="Statut"
                  labelAccessibilityVisibility="exclusive"
                  value={status}
                  onValue={(v) => setParam("status", v, "all")}
                >
                  <s-option value="all">Tous les statuts</s-option>
                  <s-option value="ACTIVE">Actif</s-option>
                  <s-option value="DRAFT">Brouillon</s-option>
                  <s-option value="ARCHIVED">Archivé</s-option>
                </Field>
                <Field
                  tag="s-select"
                  label="Collection"
                  labelAccessibilityVisibility="exclusive"
                  value={collection}
                  onValue={(v) => setParam("col", v, "")}
                  {...(collectionLoading ? { details: "Chargement…" } : {})}
                >
                  <s-option value="">Toutes les collections</s-option>
                  {collections.map((col) => (
                    <s-option key={col.id} value={col.id}>
                      {col.title}
                    </s-option>
                  ))}
                </Field>
                <Field
                  tag="s-select"
                  label="Tri"
                  labelAccessibilityVisibility="exclusive"
                  value={sort}
                  onValue={(v) => setParam("sort", v, "recent")}
                >
                  <s-option value="recent">Modifiés récemment</s-option>
                  <s-option value="title">Nom (A → Z)</s-option>
                  <s-option value="price-asc">Prix croissant</s-option>
                  <s-option value="price-desc">Prix décroissant</s-option>
                </Field>
                {quickMode ? (
                  <s-stack direction="inline" gap="small-200">
                    <s-button
                      variant="primary"
                      onClick={saveQuick}
                      {...(changedItems.length === 0 || isBusy ? { disabled: true } : {})}
                      {...(isBusy ? { loading: true } : {})}
                    >
                      Enregistrer ({changedItems.length})
                    </s-button>
                    <s-button
                      onClick={() => {
                        setDrafts({});
                        setQuickMode(false);
                      }}
                    >
                      Fermer
                    </s-button>
                  </s-stack>
                ) : (
                  <s-button icon="edit" onClick={() => setQuickMode(true)}>
                    Édition rapide
                  </s-button>
                )}
              </s-grid>
              <s-table-header-row>
                <s-table-header>
                  <Check
                    label="Tout sélectionner"
                    checked={allSelected}
                    onChecked={(on) => setSelected(on ? visibleIds : [])}
                  />
                </s-table-header>
                <s-table-header listSlot="primary">Bundle</s-table-header>
                <s-table-header>Composition</s-table-header>
                <s-table-header format="currency">Prix</s-table-header>
                <s-table-header listSlot="secondary">Statut</s-table-header>
              </s-table-header-row>
              <s-table-body>
                {filtered.map((b) => {
                  const st = STATUS_LABEL[b.status] ?? { label: b.status, tone: "critical" as const };
                  const d = draftOf(b);
                  const saving = b.normalCents > b.priceCents ? b.normalCents - b.priceCents : 0;
                  const shown = b.components.slice(0, 3);
                  return (
                    <s-table-row key={b.id}>
                      <s-table-cell>
                        <Check
                          label={`Sélectionner ${b.title}`}
                          checked={selected.includes(b.id)}
                          onChecked={(on) => toggle(b.id, on)}
                        />
                      </s-table-cell>

                      {/* Bundle : image + nom + infos */}
                      <s-table-cell>
                        {quickMode ? (
                          <Field
                            label="Nom"
                            labelAccessibilityVisibility="exclusive"
                            value={d.title}
                            onValue={(v) => setDraft(b, { title: v })}
                          />
                        ) : (
                          <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 220 }}>
                            <s-thumbnail src={b.imageUrl ?? undefined} alt={b.title} size="small" />
                            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                              <s-link href={`/app/bundles/${b.id}`}>
                                <span style={{ fontWeight: 600 }}>{b.title}</span>
                              </s-link>
                              <span style={{ color: "#616161", fontSize: 12 }}>
                                {b.components.length} produit{b.components.length > 1 ? "s" : ""} ·{" "}
                                {b.variantCount} variante{b.variantCount > 1 ? "s" : ""} · Répartition{" "}
                                {MODE_LABEL[b.priceMode]?.toLowerCase() ?? b.priceMode}
                              </span>
                            </div>
                          </div>
                        )}
                      </s-table-cell>

                      {/* Composition : une ligne par produit */}
                      <s-table-cell>
                        <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 260 }}>
                          {shown.map((c, i) => (
                            <div key={c.productId} style={{ display: "flex", alignItems: "center", gap: 8 }}>
                              <ShareDot index={i} />
                              <s-thumbnail src={c.imageUrl ?? undefined} alt={c.title} size="small-200" />
                              <span
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflow: "hidden",
                                  textOverflow: "ellipsis",
                                  whiteSpace: "nowrap",
                                  maxWidth: 260,
                                }}
                                title={c.title}
                              >
                                {c.quantity > 1 && <strong>{c.quantity} × </strong>}
                                {c.title}
                              </span>
                              <span style={{ color: "#616161", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                                {formatEuros(c.amountCents)}
                              </span>
                            </div>
                          ))}
                          {b.components.length > 3 && (
                            <span style={{ color: "#616161", fontSize: 12 }}>
                              + {b.components.length - 3} autre{b.components.length - 3 > 1 ? "s" : ""} produit
                              {b.components.length - 3 > 1 ? "s" : ""}
                            </span>
                          )}
                        </div>
                      </s-table-cell>

                      {/* Prix + économie */}
                      <s-table-cell>
                        {quickMode ? (
                          <Field
                            decimal
                            label="Prix"
                            labelAccessibilityVisibility="exclusive"
                            suffix="€"
                            value={d.price}
                            onValue={(v) => setDraft(b, { price: sanitizeDecimal(v) })}
                          />
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 4 }}>
                            <span style={{ fontWeight: 600, fontSize: 14, whiteSpace: "nowrap" }}>
                              {formatEuros(b.priceCents)}
                            </span>
                            {saving > 0 && (
                              <>
                                <span style={{ color: "#616161", fontSize: 12, whiteSpace: "nowrap" }}>
                                  au lieu de <s>{formatEuros(b.normalCents)}</s>
                                </span>
                                <s-badge tone="success">
                                  −{Math.round((saving / b.normalCents) * 100)} % pour le client
                                </s-badge>
                              </>
                            )}
                          </div>
                        )}
                      </s-table-cell>

                      <s-table-cell>
                        {b.productMissing ? (
                          <s-badge tone="critical">Produit supprimé</s-badge>
                        ) : quickMode ? (
                          <Field
                            tag="s-select"
                            label="Statut"
                            labelAccessibilityVisibility="exclusive"
                            value={d.status}
                            onValue={(v) => setDraft(b, { status: v })}
                          >
                            <s-option value="ACTIVE">Actif</s-option>
                            <s-option value="DRAFT">Brouillon</s-option>
                            <s-option value="ARCHIVED">Archivé</s-option>
                          </Field>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                            <s-badge tone={st.tone}>{st.label}</s-badge>
                            {b.alert && (
                              <span title={b.alert}>
                                <s-badge tone="critical" icon="alert-triangle">
                                  À vérifier
                                </s-badge>
                              </span>
                            )}
                            <StockLabel stock={b.stock} />
                          </div>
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

          {/* ---------- Historique ---------- */}
          {history.length > 0 && (
            <s-section>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  marginBottom: 8,
                }}
              >
                <s-heading>Historique</s-heading>
                {lastAction && (
                  <s-button icon="undo" onClick={undo} {...(isBusy ? { disabled: true } : {})}>
                    Annuler la dernière action
                  </s-button>
                )}
              </div>
              <div style={{ display: "flex", flexDirection: "column" }}>
                {history.map((h, i) => (
                  <div
                    key={h.groupId}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      padding: "8px 0",
                      borderTop: i === 0 ? "none" : "1px solid #EBEBEB",
                      opacity: h.undone ? 0.55 : 1,
                    }}
                  >
                    <span style={{ color: "#616161", fontSize: 12, width: 110, flexShrink: 0 }}>
                      {fmtDate(h.createdAt)}
                    </span>
                    <span style={{ flex: 1 }}>{h.label}</span>
                    {h.count > 1 && <s-badge>{h.count} bundles</s-badge>}
                    {h.undone && <s-badge tone="neutral">Annulé</s-badge>}
                  </div>
                ))}
              </div>
            </s-section>
          )}
        </>
      )}
    </s-page>
  );
}

function StockLabel({
  stock,
}: {
  stock: { min: number | null; max: number | null; outOfStock: number; variants: number } | null;
}) {
  if (!stock) return null;
  const grey = { color: "#616161", fontSize: 12, whiteSpace: "nowrap" as const };
  if (stock.min === null) return <span style={grey}>Stock illimité</span>;
  if (stock.outOfStock === stock.variants) return <span style={{ ...grey, color: "#C9372C" }}>Rupture</span>;
  const range =
    stock.max !== null && stock.max !== stock.min ? `${stock.min}–${stock.max}` : `${stock.min}`;
  return (
    <span style={grey}>
      Stock : {range}
      {stock.outOfStock > 0 && (
        <span style={{ color: "#C9372C" }}>
          {" "}
          · {stock.outOfStock} variante{stock.outOfStock > 1 ? "s" : ""} en rupture
        </span>
      )}
    </span>
  );
}

function StatTile({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "success" | "critical";
}) {
  const color = tone === "success" ? "#29845A" : tone === "critical" ? "#C9372C" : "#303030";
  return (
    <div
      style={{
        background: "#FFFFFF",
        borderRadius: 12,
        padding: "14px 16px",
        boxShadow: "0 1px 0 rgba(26,26,26,0.07), inset 0 0 0 1px rgba(26,26,26,0.08)",
      }}
    >
      <div style={{ color: "#616161", fontSize: 12, marginBottom: 4 }}>{label}</div>
      <div style={{ color, fontSize: 24, fontWeight: 650, lineHeight: "28px" }}>{value}</div>
    </div>
  );
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
