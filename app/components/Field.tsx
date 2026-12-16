// Petit adaptateur pour utiliser les champs Polaris (web components) avec un state React.
// React 18 ne relie pas toujours les événements des web components : on écoute
// donc directement l'événement "input"/"change" sur l'élément.
import { createElement, useEffect, useRef } from "react";

type FieldTag = "s-text-field" | "s-text-area" | "s-number-field" | "s-money-field" | "s-select";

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
  children?: React.ReactNode;
};

export function Field({ tag = "s-text-field", value, onValue, children, error, ...rest }: FieldProps) {
  const ref = useRef<HTMLElement & { value: string }>(null);
  const onValueRef = useRef(onValue);
  onValueRef.current = onValue;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => onValueRef.current(String(el.value ?? ""));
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
