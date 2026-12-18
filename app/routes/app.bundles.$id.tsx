// Écran de création / modification d'un bundle.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useNavigate } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import {
  deleteBundle,
  ensureCartTransform,
  loadBundleForm,
  saveBundle,
  type BundleFormData,
} from "../models/bundle.server";
import {
  buildPackVariants,
  centsToString,
  choiceVariantTitle,
  computeAllocation,
  splitKeepingLocked,
  toCents,
  formatEuros,
  normalPriceCents,
  type ComponentInput,
  type PriceMode,
} from "../lib/bundle-pricing";
import { getCatalogFilters } from "../models/catalog.server";
import { productSearchQuery } from "../lib/catalog";
import { Check, Field } from "../components/Field";
import { TagsField } from "../components/TagsField";

const EMPTY_FORM: BundleFormData = {
  title: "",
  descriptionHtml: "",
  status: "DRAFT",
  tags: "",
  sku: "",
  price: "",
  compareAtPrice: "",
  priceMode: "eur",
  components: [],
};

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const [cartTransform, catalog] = await Promise.all([
    ensureCartTransform(admin),
    getCatalogFilters(admin),
  ]);

  if (params.id === "new") {
    // « Dupliquer » : /app/bundles/new?from=12 part d'une copie du bundle 12.
    const fromId = Number(new URL(request.url).searchParams.get("from"));
    const source = Number.isInteger(fromId) && fromId > 0
      ? await loadBundleForm(admin, session.shop, fromId)
      : null;
    const form: BundleFormData = source
      ? {
          ...source.form,
          title: `${source.form.title} (copie)`,
          status: "DRAFT",
          sku: "",
        }
      : EMPTY_FORM;
    return {
      bundleId: null,
      form,
      duplicatedFrom: source ? source.form.title : null,
      catalog,
      stock: null,
      alert: null as string | null,
      productId: null,
      productMissing: false,
      priceSynced: false,
      mixedPrices: false,
      cartTransform,
    };
  }
  const id = Number(params.id);
  const result = Number.isInteger(id) ? await loadBundleForm(admin, session.shop, id) : null;
  if (!result) throw new Response("Bundle introuvable", { status: 404 });

  return {
    bundleId: result.bundle.id,
    form: result.form,
    productId: result.bundle.productId,
    stock: result.stock,
    alert: result.bundle.alert,
    productMissing: result.productMissing,
    priceSynced: result.priceSynced,
    mixedPrices: result.mixedPrices,
    cartTransform,
    catalog,
    duplicatedFrom: null as string | null,
  };
};

type ActionBody =
  | { intent: "save"; data: BundleFormData }
  | { intent: "delete"; deleteProduct: boolean };

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const body = (await request.json()) as ActionBody;
  const bundleId = params.id === "new" ? null : Number(params.id);

  if (body.intent === "delete") {
    if (!bundleId) return { ok: false, errors: ["Rien à supprimer."] };
    const result = await deleteBundle(admin, session.shop, bundleId, body.deleteProduct);
    return { ...result, deleted: result.ok };
  }

  try {
    return await saveBundle(admin, session.shop, body.data, bundleId);
  } catch (error) {
    return { ok: false, errors: [(error as Error).message] };
  }
};

type ActionResult = { ok: boolean; bundleId?: number; errors?: string[]; deleted?: boolean };

export default function BundleEditor() {
  const loaderData = useLoaderData<typeof loader>();
  const {
    bundleId,
    productId,
    productMissing,
    priceSynced,
    mixedPrices,
    cartTransform,
    stock,
    alert,
    catalog,
    duplicatedFrom,
  } = loaderData;
  const shopify = useAppBridge();
  const navigate = useNavigate();
  const fetcher = useFetcher<ActionResult>();

  const [form, setForm] = useState<BundleFormData>(loaderData.form);
  useEffect(() => setForm(loaderData.form), [loaderData.form]);
  const isDirty = JSON.stringify(form) !== JSON.stringify(loaderData.form);

  // Montants verrouillés : quand le prix du pack change, les autres produits s'ajustent.
  // On recalcule toujours depuis la répartition d'avant la saisie du prix (pas d'erreurs d'arrondi).
  const priceBase = useRef(loaderData.form.components);
  const fromPriceChange = useRef(false);
  useEffect(() => {
    if (fromPriceChange.current) {
      fromPriceChange.current = false;
      return;
    }
    priceBase.current = form.components;
  }, [form.components]);

  const changePrice = (value: string) =>
    setForm((f) => {
      const cents = toCents(value);
      const base = priceBase.current;
      if (f.priceMode !== "eur" || !base.some((c) => c.locked) || !Number.isFinite(cents) || cents <= 0) {
        return { ...f, price: value };
      }
      const amounts = splitKeepingLocked(
        cents,
        base.map((c) => {
          const a = toCents(c.value);
          return Number.isFinite(a) ? a : 0;
        }),
        base.map((c) => !!c.locked),
        base.map((c) => c.quantity),
      );
      if (!amounts) return { ...f, price: value };
      fromPriceChange.current = true;
      return {
        ...f,
        price: value,
        components: base.map((c, i) => ({ ...c, value: centsToString(amounts[i]) })),
      };
    });
  const lockedTotal = form.components.reduce((sum, c) => {
    const a = toCents(c.value);
    return sum + (c.locked && Number.isFinite(a) ? a : 0);
  }, 0);

  // Navigation Précédent / Suivant dans l'ordre de la liste (filtres compris).
  const nav = useBundleNavigation(bundleId);
  const goNextAfterSave = useRef(false);
  const goTo = (id: number | undefined) => {
    if (!id) return;
    if (isDirty && !window.confirm("Des modifications ne sont pas enregistrées. Continuer sans enregistrer ?")) {
      return;
    }
    navigate(`/app/bundles/${id}`);
  };

  const duplicate = () => {
    if (!bundleId) return;
    if (isDirty && !window.confirm("Des modifications ne sont pas enregistrées. Dupliquer quand même (sans elles) ?")) {
      return;
    }
    navigate(`/app/bundles/new?from=${bundleId}`);
  };

  const isSaving = fetcher.state !== "idle";
  const serverErrors = fetcher.data && !fetcher.data.ok ? fetcher.data.errors ?? [] : [];

  // Après l'enregistrement : message + redirection vers l'écran du bundle.
  useEffect(() => {
    if (fetcher.state !== "idle" || !fetcher.data?.ok) return;
    if (fetcher.data.deleted) {
      shopify.toast.show("Bundle supprimé");
      navigate("/app");
      return;
    }
    shopify.toast.show("Bundle enregistré");
    if (goNextAfterSave.current) {
      goNextAfterSave.current = false;
      // Dernier bundle de la liste : on revient à la liste.
      navigate(nav.next ? `/app/bundles/${nav.next}` : nav.back);
      return;
    }
    goNextAfterSave.current = false;
    if (!bundleId && fetcher.data.bundleId) navigate(`/app/bundles/${fetcher.data.bundleId}`);
  }, [fetcher.state, fetcher.data, bundleId, navigate, shopify, nav.next, nav.back]);

  const set = <K extends keyof BundleFormData>(key: K, value: BundleFormData[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const setComponent = (index: number, patch: Partial<ComponentInput>) =>
    setForm((f) => ({
      ...f,
      components: f.components.map((c, i) => (i === index ? { ...c, ...patch } : c)),
    }));

  const removeComponent = (index: number) =>
    setForm((f) => ({ ...f, components: f.components.filter((_, i) => i !== index) }));

  const moveComponent = (index: number, delta: number) =>
    setForm((f) => {
      const next = [...f.components];
      const target = index + delta;
      if (target < 0 || target >= next.length) return f;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...f, components: next };
    });

  // Filtres du sélecteur de produits : collection, tag, vendeur.
  const [pickFilter, setPickFilter] = useState({ collectionId: "", tag: "", vendor: "" });
  const [showPickFilter, setShowPickFilter] = useState(false);
  const filterQuery = productSearchQuery(pickFilter);

  // Ouvre le sélecteur de produits Shopify (recherche, filtres, choix des variantes).
  const pickProducts = async () => {
    // Avec un filtre, on AJOUTE aux produits déjà choisis (ceux hors filtre sont gardés).
    const merge = filterQuery !== "";
    const selection = await shopify.resourcePicker({
      type: "product",
      action: "select",
      multiple: true,
      filter: { variants: true, ...(merge ? { query: filterQuery } : {}) },
      // Les « choix au client » se modifient avec leur propre bouton.
      selectionIds: form.components
        .filter((c) => !c.choice)
        .map((c) => ({
          id: c.productId,
          variants: c.variants.map((v) => ({ id: v.id })),
        })),
    });
    if (!selection) return;

    setForm((f) => {
      const picked = selection
        .filter((p) => p.id !== productId)
        .map((p) => {
          const previous = f.components.find((c) => !c.choice && c.productId === p.id);
          const variants = (p.variants ?? [])
            .filter((v) => v.id)
            .map((v) => ({
              id: v.id as string,
              title: v.title || "Default Title",
              price: String(v.price ?? "0"),
            }));
          return {
            productId: p.id,
            productTitle: p.title,
            imageUrl: p.images?.[0]?.originalSrc ?? previous?.imageUrl ?? null,
            quantity: previous?.quantity ?? 1,
            variants,
            value: previous?.value ?? "",
            locked: previous?.locked ?? false,
          };
        });
      // On garde l'ordre actuel ; les nouveaux produits vont à la fin.
      const kept = f.components.flatMap((c) => {
        if (c.choice) return [c];
        const updated = picked.find((p) => p.productId === c.productId);
        if (updated) return [updated];
        return merge ? [c] : [];
      });
      const added = picked.filter((p) => !f.components.some((c) => !c.choice && c.productId === p.productId));
      return { ...f, components: [...kept, ...added] };
    });
  };

  // « Choix au client » : le client choisit UN produit parmi plusieurs fiches produit
  // (ex. un vinyle parmi 3). index = choix à modifier, sinon un nouveau choix est ajouté.
  const pickChoice = async (index?: number) => {
    const current = index === undefined ? undefined : form.components[index];
    const byProduct = new Map<string, { id: string }[]>();
    for (const v of current?.variants ?? []) {
      const pid = v.productId ?? current!.productId;
      byProduct.set(pid, [...(byProduct.get(pid) ?? []), { id: v.id }]);
    }
    const selection = await shopify.resourcePicker({
      type: "product",
      action: "select",
      multiple: true,
      filter: { variants: true, ...(filterQuery ? { query: filterQuery } : {}) },
      selectionIds: [...byProduct.entries()].map(([id, variants]) => ({ id, variants })),
    });
    if (!selection || selection.length === 0) return;

    const variants = selection
      .filter((p) => p.id !== productId)
      .flatMap((p) =>
        (p.variants ?? [])
          .filter((v) => v.id)
          .map((v) => ({
            id: v.id as string,
            title: choiceVariantTitle(p.title, v.title || "Default Title"),
            price: String(v.price ?? "0"),
            productId: p.id,
            productTitle: p.title,
          })),
      );
    if (variants.length === 0) return;
    const imageUrl = selection[0].images?.[0]?.originalSrc ?? current?.imageUrl ?? null;

    setForm((f) => {
      if (current && index !== undefined) {
        return {
          ...f,
          components: f.components.map((c, i) =>
            i === index ? { ...c, productId: variants[0].productId, variants, imageUrl } : c,
          ),
        };
      }
      const choice: ComponentInput = {
        choice: true,
        productId: variants[0].productId,
        productTitle: "Au choix",
        quantity: 1,
        variants,
        value: "",
        imageUrl,
        locked: false,
      };
      return { ...f, components: [...f.components, choice] };
    });
  };

  const priceCents = toCents(form.price);
  const allocation = useMemo(
    () => computeAllocation(form.priceMode, priceCents, form.components),
    [form.priceMode, priceCents, form.components],
  );
  const pack = useMemo(() => buildPackVariants(form.components), [form.components]);
  const normalCents = useMemo(() => normalPriceCents(form.components), [form.components]);

  // Remplit automatiquement les montants au prorata (point de départ pratique).
  const fillProrata = () => {
    const auto = computeAllocation("auto", priceCents, form.components);
    if (!auto.ok) return;
    // Mode € : les montants verrouillés sont gardés, le reste est réparti au prorata.
    const amounts =
      form.priceMode === "eur" && form.components.some((c) => c.locked)
        ? splitKeepingLocked(
            priceCents,
            form.components.map((c) => {
              const a = toCents(c.value);
              return Number.isFinite(a) ? a : 0;
            }),
            form.components.map((c) => !!c.locked),
            form.components.map((c) => c.quantity),
            auto.amounts,
          ) ?? auto.amounts
        : auto.amounts;
    setForm((f) => ({
      ...f,
      components: f.components.map((c, i) => ({
        ...c,
        value:
          f.priceMode === "percent"
            ? String(Math.round((amounts[i] / priceCents) * 10000) / 100)
            : centsToString(amounts[i]),
      })),
    }));
  };

  const canSave =
    form.title.trim() !== "" &&
    Number.isFinite(priceCents) &&
    priceCents > 0 &&
    form.components.length > 0 &&
    allocation.ok &&
    !pack.error;

  // Pourquoi on ne peut pas enregistrer (affiché sous les boutons).
  const blockReason = !form.title.trim()
    ? "Le titre du pack est vide."
    : !(Number.isFinite(priceCents) && priceCents > 0)
      ? "Le prix du pack est vide ou invalide."
      : form.components.length === 0
        ? "Ajoute au moins un produit."
        : pack.error
          ? pack.error
          : !allocation.ok
            ? allocation.error ?? "La répartition du prix n’est pas complète."
            : null;

  const save = (thenNext = false) => {
    if (!canSave) return;
    goNextAfterSave.current = thenNext;
    fetcher.submit({ intent: "save", data: form } as unknown as Record<string, never>, {
      method: "POST",
      encType: "application/json",
    });
  };

  const remove = () => {
    const deleteProduct = window.confirm(
      "Supprimer aussi le produit pack dans Shopify ?\n\nOK = supprimer le bundle ET le produit pack\nAnnuler = ne rien supprimer",
    );
    if (!deleteProduct) return;
    fetcher.submit({ intent: "delete", deleteProduct: true } as unknown as Record<string, never>, {
      method: "POST",
      encType: "application/json",
    });
  };

  const remainingLabel =
    form.priceMode === "percent"
      ? `${Number.isFinite(allocation.remaining) ? allocation.remaining.toFixed(2) : "?"} %`
      : `${Number.isFinite(allocation.remaining) ? centsToString(allocation.remaining) : "?"} €`;

  return (
    <s-page heading={bundleId ? form.title || "Bundle" : "Nouveau bundle"}>
      <s-link slot="breadcrumb-actions" href={nav.back}>
        Bundles
      </s-link>
      <s-button
        slot="primary-action"
        variant="primary"
        onClick={() => save(false)}
        {...(isSaving ? { loading: true } : {})}
        {...(!canSave ? { disabled: true } : {})}
      >
        Enregistrer
      </s-button>
      {bundleId && (
        <s-button slot="secondary-actions" icon="duplicate" onClick={duplicate}>
          Dupliquer
        </s-button>
      )}
      {bundleId && (
        <s-button slot="secondary-actions" tone="critical" onClick={remove}>
          Supprimer
        </s-button>
      )}

      {bundleId && (
        <s-box paddingBlockEnd="base">
          <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
            <s-stack direction="inline" gap="small-200" alignItems="center">
              <s-button icon="chevron-left" {...(!nav.prev ? { disabled: true } : {})} onClick={() => goTo(nav.prev)}>
                Précédent
              </s-button>
              {nav.total > 0 && (
                <s-text color="subdued">
                  {nav.position} / {nav.total}
                </s-text>
              )}
              <s-button icon="chevron-right" {...(!nav.next ? { disabled: true } : {})} onClick={() => goTo(nav.next)}>
                Suivant
              </s-button>
            </s-stack>
            <s-button
              variant="primary"
              {...(!canSave ? { disabled: true } : {})}
              onClick={() => save(true)}
              {...(isSaving ? { loading: true } : {})}
            >
              {nav.next ? "Enregistrer et passer au suivant" : "Enregistrer et revenir à la liste"}
            </s-button>
          </s-stack>
          {blockReason && (
            <s-text tone="critical">Enregistrement impossible : {blockReason}</s-text>
          )}
        </s-box>
      )}

      {duplicatedFrom && (
        <s-banner tone="info" heading={`Copie de « ${duplicatedFrom} »`}>
          <s-paragraph>
            Tout est repris : produits, variantes, quantités et répartition du prix. Change ce que
            tu veux puis clique sur « Enregistrer » : un nouveau produit pack sera créé (en
            brouillon). Le bundle d’origine ne bouge pas.
          </s-paragraph>
        </s-banner>
      )}
      {!cartTransform.active && (
        <s-banner tone="warning" heading="Répartition du prix au panier pas encore active">
          <s-paragraph>
            La fonction « bundle-price-split » n’est pas encore activée sur la boutique. Lance
            l’app avec « shopify app dev » puis recharge cette page. Détail : {cartTransform.error}
          </s-paragraph>
        </s-banner>
      )}
      {productMissing && (
        <s-banner tone="critical" heading="Produit pack introuvable">
          <s-paragraph>
            Le produit pack a été supprimé dans Shopify. Enregistre pour le recréer.
          </s-paragraph>
        </s-banner>
      )}
      {alert && (
        <s-banner tone="critical" heading="Ce bundle demande ton attention">
          <s-paragraph>{alert}</s-paragraph>
          <s-paragraph>Corrige les produits ci-dessous puis enregistre : l’alerte disparaîtra.</s-paragraph>
        </s-banner>
      )}
      {priceSynced && (
        <s-banner tone="info" heading="Prix mis à jour depuis Shopify">
          <s-paragraph>
            Le prix a été modifié dans la fiche produit Shopify. L’app l’a repris et a recalculé
            la part de chaque produit au prorata. Vérifie la répartition ci-dessous.
          </s-paragraph>
        </s-banner>
      )}
      {mixedPrices && (
        <s-banner tone="warning" heading="Les variantes du pack n’ont pas toutes le même prix">
          <s-paragraph>
            Dans Shopify, le prix a été changé sur une seule variante. En enregistrant ici, toutes
            les variantes reprendront le prix du pack ci-contre.
          </s-paragraph>
        </s-banner>
      )}
      {serverErrors.length > 0 && (
        <s-banner tone="critical" heading="Impossible d'enregistrer">
          <s-unordered-list>
            {serverErrors.map((e) => (
              <s-list-item key={e}>{e}</s-list-item>
            ))}
          </s-unordered-list>
        </s-banner>
      )}

      {/* ---------- Titre et description (1re carte, comme la fiche produit Shopify) ---------- */}
      <s-section>
        <s-stack gap="base">
          <Field label="Titre" placeholder="Ex. Pack t-shirt + vinyle" value={form.title} onValue={(v) => set("title", v)} />
          <Field
            tag="s-text-area"
            label="Description"
            rows={4}
            value={form.descriptionHtml}
            onValue={(v) => set("descriptionHtml", v)}
          />
        </s-stack>
      </s-section>

      {/* ---------- Produits du bundle ---------- */}
      <s-section heading="Produits du bundle">
        <s-stack gap="base">
          {/* Filtres du sélecteur de produits */}
          <s-stack direction="inline" gap="small-200" alignItems="center">
            <s-button variant="tertiary" icon="filter" onClick={() => setShowPickFilter((v) => !v)}>
              {showPickFilter ? "Masquer les filtres" : "Filtrer les produits par collection, tag ou vendeur"}
            </s-button>
            {filterQuery && !showPickFilter && <s-badge tone="info">Filtre actif</s-badge>}
          </s-stack>
          {showPickFilter && (
            <s-box padding="base" background="subdued" borderRadius="base">
              <s-stack gap="small">
                <s-grid gridTemplateColumns="1fr 1fr 1fr auto" gap="small-200" alignItems="end">
                  <Field
                    tag="s-select"
                    label="Collection"
                    value={pickFilter.collectionId}
                    onValue={(v) => setPickFilter((f) => ({ ...f, collectionId: v }))}
                  >
                    <s-option value="">Toutes</s-option>
                    {catalog.collections.map((col) => (
                      <s-option key={col.id} value={col.id}>
                        {col.title}
                      </s-option>
                    ))}
                  </Field>
                  <Field
                    tag="s-select"
                    label="Tag"
                    value={pickFilter.tag}
                    onValue={(v) => setPickFilter((f) => ({ ...f, tag: v }))}
                  >
                    <s-option value="">Tous</s-option>
                    {catalog.tags.map((t) => (
                      <s-option key={t} value={t}>
                        {t}
                      </s-option>
                    ))}
                  </Field>
                  <Field
                    tag="s-select"
                    label="Vendeur"
                    value={pickFilter.vendor}
                    onValue={(v) => setPickFilter((f) => ({ ...f, vendor: v }))}
                  >
                    <s-option value="">Tous</s-option>
                    {catalog.vendors.map((v) => (
                      <s-option key={v} value={v}>
                        {v}
                      </s-option>
                    ))}
                  </Field>
                  <s-button
                    variant="tertiary"
                    onClick={() => setPickFilter({ collectionId: "", tag: "", vendor: "" })}
                    {...(!filterQuery ? { disabled: true } : {})}
                  >
                    Effacer
                  </s-button>
                </s-grid>
                <s-text color="subdued">
                  {filterQuery
                    ? "Le sélecteur ne montrera que les produits qui correspondent. Les produits choisis s’ajoutent à ceux déjà dans le bundle."
                    : "Choisis un filtre puis clique sur le bouton pour ajouter des produits."}
                </s-text>
              </s-stack>
            </s-box>
          )}
          {form.components.length === 0 && (
            <s-box padding="large" border="base" borderRadius="base" background="subdued">
              <s-stack gap="small" alignItems="center">
                <s-icon type="product" />
                <s-text type="strong">Aucun produit pour l’instant</s-text>
                <s-text color="subdued">
                  Choisis les produits du pack : tu peux chercher, filtrer et choisir les variantes
                  incluses (par exemple toutes les tailles).
                </s-text>
                <s-button-group>
                  <s-button slot="primary-action" variant="primary" icon="product" onClick={pickProducts}>
                    Choisir les produits
                  </s-button>
                  <s-button slot="secondary-actions" onClick={() => pickChoice()}>
                    Ajouter un produit au choix
                  </s-button>
                </s-button-group>
              </s-stack>
            </s-box>
          )}

          {form.components.map((c, index) => {
            const amount = allocation.amounts[index];
            const hasAmount = amount !== undefined && Number.isFinite(amount);
            const share = hasAmount && priceCents > 0 ? Math.round((amount / priceCents) * 1000) / 10 : null;
            const unitNormal = toCents(c.variants[0]?.price ?? "0");
            return (
              <s-box key={c.choice ? `choice:${index}` : c.productId} padding="base" border="base" borderRadius="large">
                <s-stack gap="base">
                  <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
                    <s-stack direction="inline" gap="base" alignItems="center">
                      <s-thumbnail src={c.imageUrl ?? undefined} alt={c.productTitle} size="small" />
                      <s-stack gap="small-300">
                        <s-stack direction="inline" gap="small-200" alignItems="center">
                          <s-text type="strong">{c.productTitle}</s-text>
                          {c.choice && <s-badge tone="info">Au choix du client</s-badge>}
                          {c.locked && form.priceMode === "eur" && (
                            <s-badge icon="lock" tone="info">Verrouillé</s-badge>
                          )}
                        </s-stack>
                        <s-text color="subdued">
                          {c.choice ? `${c.variants.length} possibilité${c.variants.length > 1 ? "s" : ""} · ` : ""}
                          Prix normal : {formatEuros(unitNormal)}
                          {c.quantity > 1 ? ` × ${c.quantity} = ${formatEuros(unitNormal * c.quantity)}` : ""}
                        </s-text>
                      </s-stack>
                    </s-stack>
                    <s-button-group>
                      <s-button
                        slot="secondary-actions"
                        variant="tertiary"
                        icon="arrow-up"
                        accessibilityLabel="Monter"
                        onClick={() => moveComponent(index, -1)}
                      />
                      <s-button
                        slot="secondary-actions"
                        variant="tertiary"
                        icon="arrow-down"
                        accessibilityLabel="Descendre"
                        onClick={() => moveComponent(index, 1)}
                      />
                      <s-button
                        slot="secondary-actions"
                        variant="tertiary"
                        tone="critical"
                        icon="delete"
                        accessibilityLabel="Retirer"
                        onClick={() => removeComponent(index)}
                      />
                    </s-button-group>
                  </s-stack>

                  {c.choice && (
                    <Field
                      label="Nom du choix (affiché au client)"
                      placeholder="Ex. Vinyle au choix"
                      value={c.productTitle}
                      onValue={(v) => setComponent(index, { productTitle: v })}
                      details="C’est le nom de l’option sur la fiche du pack. Le client choisit une des possibilités ci-dessous."
                    />
                  )}

                  <s-stack direction="inline" gap="small-200" alignItems="center">
                    {c.variants.map((v) => (
                      <s-badge key={v.id}>{v.title === "Default Title" ? "Variante unique" : v.title}</s-badge>
                    ))}
                    {c.choice && (
                      <s-button variant="tertiary" icon="edit" onClick={() => pickChoice(index)}>
                        Modifier les produits du choix
                      </s-button>
                    )}
                  </s-stack>

                  <s-grid gridTemplateColumns="1fr 2fr 1.5fr" gap="base" alignItems="end">
                    <Field
                      tag="s-number-field"
                      label="Quantité"
                      min={1}
                      step={1}
                      value={String(c.quantity)}
                      onValue={(v) => setComponent(index, { quantity: Math.max(1, Math.floor(Number(v) || 1)) })}
                    />
                    {form.priceMode !== "auto" ? (
                      <Field
                        tag="s-text-field"
                        decimal
                        label={form.priceMode === "percent" ? "Part du prix (%)" : "Part du prix (€, quantité incluse)"}
                        suffix={form.priceMode === "percent" ? "%" : "€"}
                        placeholder="0"
                        value={c.value}
                        onValue={(v) => setComponent(index, { value: v })}
                      />
                    ) : (
                      <s-stack gap="small-300">
                        <s-text color="subdued">Part calculée automatiquement</s-text>
                        <s-text type="strong">{hasAmount ? formatEuros(amount) : "—"}</s-text>
                      </s-stack>
                    )}
                    <s-box padding="small" background="subdued" borderRadius="base">
                      <s-stack gap="small-300">
                        <s-text color="subdued">Au panier</s-text>
                        <s-text type="strong">
                          {hasAmount ? `${formatEuros(amount / c.quantity)} / unité` : "—"}
                        </s-text>
                        <s-text color="subdued">{share !== null ? `${share} % du pack` : ""}</s-text>
                      </s-stack>
                    </s-box>
                  </s-grid>
                  {form.priceMode === "eur" && (
                    <Check
                      label="Verrouiller ce montant (il ne bouge pas quand le prix du pack change)"
                      labelAccessibilityVisibility="visible"
                      checked={!!c.locked}
                      onChecked={(on) => setComponent(index, { locked: on })}
                    />
                  )}
                </s-stack>
              </s-box>
            );
          })}

          {form.components.length > 0 && (
            <s-stack direction="inline" gap="base" alignItems="center" justifyContent="space-between">
              <s-button-group>
                <s-button slot="secondary-actions" onClick={pickProducts} icon="plus">
                  Ajouter / modifier les produits
                </s-button>
                <s-button slot="secondary-actions" onClick={() => pickChoice()} icon="plus">
                  Ajouter un produit au choix
                </s-button>
              </s-button-group>
              {pack.error ? (
                <s-badge tone="critical">{pack.error}</s-badge>
              ) : (
                <s-text color="subdued">
                  Le pack aura {pack.variants.length} variante{pack.variants.length > 1 ? "s" : ""}
                  {pack.options.length && pack.options[0].name !== "Title"
                    ? ` (options : ${pack.options.map((o) => o.name).join(", ")})`
                    : ""}
                </s-text>
              )}
            </s-stack>
          )}
        </s-stack>
      </s-section>

      {/* ---------- Prix + répartition ---------- */}
      <s-section heading="Prix">
        <s-stack gap="base">
          <s-grid gridTemplateColumns="1fr 1fr" gap="base">
            <Field
              label="Prix"
              decimal
              suffix="€"
              placeholder="0,00"
              value={form.price}
              onValue={changePrice}
              {...(form.priceMode === "eur" && lockedTotal > 0
                ? { details: `Montants verrouillés : ${formatEuros(lockedTotal)}. Les autres produits s’ajustent.` }
                : {})}
            />
            <Field
              label="Prix barré"
              decimal
              suffix="€"
              placeholder="0,00"
              value={form.compareAtPrice}
              onValue={(v) => set("compareAtPrice", v)}
            />
          </s-grid>
          <s-divider />
          <Field
            tag="s-select"
            label="Répartition du prix entre les produits"
            value={form.priceMode}
            onValue={(v) => set("priceMode", v as PriceMode)}
          >
            <s-option value="eur">Manuel en euros</s-option>
            <s-option value="percent">Manuel en pourcentage</s-option>
            <s-option value="auto">Automatique (au prorata du prix des produits)</s-option>
          </Field>

          {form.components.length > 0 && (
            <>
              {/* Récapitulatif : même présentation que le résumé d'une commande Shopify */}
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">Produit</s-table-header>
                  <s-table-header format="numeric">Quantité</s-table-header>
                  <s-table-header format="currency">Prix unitaire au panier</s-table-header>
                  <s-table-header format="numeric">Part</s-table-header>
                  <s-table-header listSlot="secondary" format="currency">Total</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {form.components.map((c, i) => {
                    const a = allocation.amounts[i];
                    const ok = a !== undefined && Number.isFinite(a);
                    return (
                      <s-table-row key={c.choice ? `choice:${i}` : c.productId}>
                        <s-table-cell>{c.productTitle}</s-table-cell>
                        <s-table-cell>{c.quantity}</s-table-cell>
                        <s-table-cell>{ok ? formatEuros(a / c.quantity) : "—"}</s-table-cell>
                        <s-table-cell>
                          {ok && priceCents > 0 ? `${Math.round((a / priceCents) * 1000) / 10} %` : "—"}
                        </s-table-cell>
                        <s-table-cell>{ok ? formatEuros(a) : "—"}</s-table-cell>
                      </s-table-row>
                    );
                  })}
                </s-table-body>
              </s-table>

              <s-stack gap="small-200">
                <SummaryLine label="Prix du pack" value={formatEuros(priceCents)} strong />
                <SummaryLine
                  label="Réparti"
                  value={formatEuros(allocation.amounts.reduce((sum, a) => sum + (Number.isFinite(a) ? a : 0), 0))}
                />
                <SummaryLine
                  label="Reste à répartir"
                  value={form.priceMode === "auto" ? "0,00 €" : remainingLabel}
                  tone={allocation.ok ? undefined : "critical"}
                />
                {normalCents > priceCents && priceCents > 0 && (
                  <SummaryLine
                    label={`Économie client (prix normal ${formatEuros(normalCents)})`}
                    value={`${formatEuros(normalCents - priceCents)} (−${Math.round(((normalCents - priceCents) / normalCents) * 100)} %)`}
                  />
                )}
              </s-stack>


              <s-stack direction="inline" gap="base" alignItems="center">
                <s-badge tone={allocation.ok ? "success" : "critical"} icon={allocation.ok ? "check" : "alert-triangle"}>
                  {allocation.ok ? "Répartition complète" : allocation.error ?? "Répartition incomplète"}
                </s-badge>
                {form.priceMode !== "auto" && (
                  <s-button variant="tertiary" onClick={fillProrata}>
                    Pré-remplir au prorata
                  </s-button>
                )}
              </s-stack>
            </>
          )}
          <s-text color="subdued">
            Au panier et dans les commandes, le pack est remplacé par ses produits, chacun avec la
            part de prix choisie ici (TVA, rapports et remboursements par produit).
          </s-text>
        </s-stack>
      </s-section>

      {/* ---------- Stock ---------- */}
      <s-section heading="Stock">
        <s-stack gap="base">
          <Field
            label="SKU"
            details="Avec plusieurs variantes : SKU-1, SKU-2…"
            value={form.sku}
            onValue={(v) => set("sku", v)}
          />
          {stock && (
            <s-text color="subdued">
              {stock.min === null
                ? "Non suivi : les produits du pack n’ont pas de suivi de stock."
                : `${stock.max !== null && stock.max !== stock.min ? `${stock.min} à ${stock.max}` : stock.min} en stock${stock.outOfStock ? ` · ${stock.outOfStock} variante(s) en rupture` : ""}. Calculé sur le produit le moins disponible.`}
            </s-text>
          )}
        </s-stack>
      </s-section>

      {/* ---------- Colonne de droite, comme la fiche produit Shopify ---------- */}
      <s-section slot="aside" heading="Statut">
        <Field
          tag="s-select"
          label="Statut"
          labelAccessibilityVisibility="exclusive"
          value={form.status}
          onValue={(v) => set("status", v as BundleFormData["status"])}
        >
          <s-option value="ACTIVE">Actif</s-option>
          <s-option value="DRAFT">Brouillon</s-option>
          <s-option value="ARCHIVED">Archivé</s-option>
        </Field>
      </s-section>

      <s-section slot="aside" heading="Organisation du produit">
        <s-stack gap="base">
          <TagsField label="Tags" value={form.tags} onChange={(v) => set("tags", v)} />
          {productId && (
            <s-link href={`shopify://admin/products/${productId.split("/").pop()}`} target="_blank">
              Images, SEO et collections : modifier dans Shopify
            </s-link>
          )}
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Synchronisation">
        <Check
          label="Ajouter automatiquement les nouvelles variantes (ex. nouvelle taille)"
          labelAccessibilityVisibility="visible"
          checked={form.includeNewVariants ?? true}
          onChecked={(on) => set("includeNewVariants", on)}
        />
      </s-section>
    </s-page>
  );
}

/** Ligne « libellé … montant », comme le résumé de paiement d'une commande Shopify. */
function SummaryLine({
  label,
  value,
  strong,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: "critical";
}) {
  return (
    <s-stack direction="inline" justifyContent="space-between" gap="base">
      <s-text {...(strong ? { type: "strong" } : {})}>{label}</s-text>
      <s-text {...(strong ? { type: "strong" } : {})} {...(tone ? { tone } : {})}>
        {value}
      </s-text>
    </s-stack>
  );
}

/**
 * Lit l'ordre des bundles affichés dans la liste (mémorisé par la liste dans le navigateur)
 * pour proposer Précédent / Suivant et le retour à la liste avec les mêmes filtres.
 */
function useBundleNavigation(bundleId: number | null) {
  const [nav, setNav] = useState<{
    prev?: number;
    next?: number;
    position: number;
    total: number;
    back: string;
  }>({ position: 0, total: 0, back: "/app" });

  useEffect(() => {
    try {
      const order = JSON.parse(sessionStorage.getItem("bobw.order") ?? "[]") as number[];
      const search = sessionStorage.getItem("bobw.listSearch") ?? "";
      const index = bundleId ? order.indexOf(bundleId) : -1;
      setNav({
        prev: index > 0 ? order[index - 1] : undefined,
        next: index >= 0 && index < order.length - 1 ? order[index + 1] : undefined,
        position: index + 1,
        total: index >= 0 ? order.length : 0,
        back: `/app${search}`,
      });
    } catch {
      setNav({ position: 0, total: 0, back: "/app" });
    }
  }, [bundleId]);

  return nav;
}

export const headers: HeadersFunction = (headersArgs) => boundary.headers(headersArgs);
