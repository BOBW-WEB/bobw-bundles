// Petit adaptateur pour utiliser les champs Polaris (web components) avec un state React.
// React 18 ne relie pas toujours les événements des web components : on écoute
// donc directement l'événement "input"/"change" sur l'élément.
import { createElement, useEffect, useRef } from "react";

type FieldTag =
  | "s-text-field"
  | "s-text-area"
  | "s-number-field"
  | "s-money-field"
  | "s-search-field"
  | "s-select";

type FieldProps = {
  tag?: FieldTag;
  value: string;
  onValue: (value: string) => void;
  label?: string;
  labelAccessibilityVisibility?: "visible" | "exclusive";
  details?: string;
  error?: string;
  placeholder?: string;
  prefix?: string;
  suffix?: string;
  min?: number;
  max?: number;
  step?: number;
  rows?: number;
  /** Champ de nombre (prix, %) : seuls les chiffres et une virgule sont acceptés. */
  decimal?: boolean;
  children?: React.ReactNode;
};

/** Garde seulement les chiffres et un séparateur décimal, 2 décimales max. "12a,5x0" -> "12,50" */
export function sanitizeDecimal(raw: string): string {
  const cleaned = raw.replace(/[^\d.,]/g, "");
  const sepIndex = cleaned.search(/[.,]/);
  if (sepIndex === -1) return cleaned;
  const intPart = cleaned.slice(0, sepIndex);
  const decPart = cleaned.slice(sepIndex + 1).replace(/[.,]/g, "").slice(0, 2);
  return `${intPart}${cleaned[sepIndex]}${decPart}`;
}

export function Field({
  tag = "s-text-field",
  value,
  onValue,
  children,
  error,
  decimal = false,
  ...rest
}: FieldProps) {
  const ref = useRef<HTMLElement & { value: string }>(null);
  const onValueRef = useRef(onValue);
  onValueRef.current = onValue;
  const decimalRef = useRef(decimal);
  decimalRef.current = decimal;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => {
      const raw = String(el.value ?? "");
      const next = decimalRef.current ? sanitizeDecimal(raw) : raw;
      // Efface tout de suite les lettres tapées dans un champ de nombre.
      if (next !== raw) el.value = next;
      onValueRef.current(next);
    };
    el.addEventListener("input", handler);
    el.addEventListener("change", handler);
    return () => {
      el.removeEventListener("input", handler);
      el.removeEventListener("change", handler);
    };
  }, []);

  // Garde le champ synchronisé quand la valeur change depuis le code.
  useEffect(() => {
    const el = ref.current;
    if (el && el.value !== value) el.value = value;
  }, [value]);

  const props: Record<string, unknown> = { ref, value, ...rest };
  if (error) props.error = error;
  return createElement(tag, props, children);
}

/** Case à cocher Polaris reliée à un state React. */
export function Check({
  checked,
  onChecked,
  label,
  labelAccessibilityVisibility = "exclusive",
}: {
  checked: boolean;
  onChecked: (checked: boolean) => void;
  label: string;
  labelAccessibilityVisibility?: "visible" | "exclusive";
}) {
  const ref = useRef<HTMLElement & { checked: boolean }>(null);
  const onCheckedRef = useRef(onChecked);
  onCheckedRef.current = onChecked;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => onCheckedRef.current(Boolean(el.checked));
    el.addEventListener("change", handler);
    return () => el.removeEventListener("change", handler);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (el && el.checked !== checked) el.checked = checked;
  }, [checked]);

  return createElement("s-checkbox", { ref, label, labelAccessibilityVisibility });
}
