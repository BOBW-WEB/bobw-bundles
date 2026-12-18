// Champ de tags comme dans l'admin Shopify : on tape un tag, Entrée (ou virgule)
// l'ajoute sous forme de pastille, la croix de la pastille le retire.
// La valeur reste un texte « tag1, tag2 » pour le reste de l'app.
import { createElement, useEffect, useRef, useState } from "react";

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
};

const split = (text: string) =>
  text
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

export function TagsField({ label, value, onChange, placeholder }: Props) {
  const tags = split(value);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLElement & { value: string }>(null);
  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const add = (raw: string) => {
    const fresh = split(raw).filter(
      (t) => !tagsRef.current.some((x) => x.toLowerCase() === t.toLowerCase()),
    );
    if (fresh.length) onChangeRef.current([...tagsRef.current, ...fresh].join(", "));
  };

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    // Virgule tapée : on ajoute ce qui est avant.
    const onInput = () => {
      const text = String(el.value ?? "");
      if (!text.includes(",")) return;
      const parts = text.split(",");
      const rest = parts.pop() ?? "";
      add(parts.join(","));
      el.value = rest;
    };
    // Entrée : on ajoute le tag.
    const onKey = (event: Event) => {
      if ((event as KeyboardEvent).key !== "Enter") return;
      event.preventDefault();
      add(String(el.value ?? ""));
      el.value = "";
    };
    // En quittant le champ : on garde ce qui a été tapé.
    const onBlur = () => {
      if (String(el.value ?? "").trim()) {
        add(String(el.value));
        el.value = "";
      }
    };
    el.addEventListener("input", onInput);
    el.addEventListener("keydown", onKey);
    el.addEventListener("blur", onBlur);
    return () => {
      el.removeEventListener("input", onInput);
      el.removeEventListener("keydown", onKey);
      el.removeEventListener("blur", onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const remove = (tag: string) =>
    onChangeRef.current(tagsRef.current.filter((t) => t !== tag).join(", "));

  // Présentation comme la carte « Balises » de Shopify : titre + bouton « + »,
  // puis les tags en pastilles. Le champ de saisie s'ouvre avec le « + ».
  return (
    <s-stack gap="small-200">
      <s-stack direction="inline" justifyContent="space-between" alignItems="center">
        <s-text type="strong">{label}</s-text>
        <s-button
          variant="tertiary"
          icon="plus"
          accessibilityLabel={`Ajouter des ${label.toLowerCase()}`}
          onClick={() => {
            setOpen(true);
            setTimeout(() => inputRef.current?.focus(), 0);
          }}
        />
      </s-stack>
      <div hidden={!open}>
        {createElement("s-text-field", {
          ref: inputRef,
          label,
          labelAccessibilityVisibility: "exclusive",
          placeholder: placeholder ?? "Ajouter un tag puis Entrée",
        })}
      </div>
      {tags.length === 0 && !open && <s-text color="subdued">Aucun tag</s-text>}
      {tags.length > 0 && (
        <s-stack direction="inline" gap="small-200">
          {tags.map((t) => (
            <TagChip key={t} tag={t} onRemove={() => remove(t)} />
          ))}
        </s-stack>
      )}
    </s-stack>
  );
}

function TagChip({ tag, onRemove }: { tag: string; onRemove: () => void }) {
  const ref = useRef<HTMLElement>(null);
  const onRemoveRef = useRef(onRemove);
  onRemoveRef.current = onRemove;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => onRemoveRef.current();
    el.addEventListener("remove", handler);
    return () => el.removeEventListener("remove", handler);
  }, []);
  return createElement(
    "s-clickable-chip",
    { ref, removable: true, accessibilityLabel: `Retirer le tag ${tag}` },
    tag,
  );
}
