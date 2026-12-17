// Barre colorée qui montre la part de chaque produit dans le prix du pack.
export const SHARE_COLORS = [
  "#2C6ECB",
  "#29845A",
  "#E36F1E",
  "#8051FF",
  "#C9372C",
  "#00A0AC",
  "#B98900",
  "#D82C8F",
];

export function shareColor(index: number) {
  return SHARE_COLORS[index % SHARE_COLORS.length];
}

export function ShareBar({
  parts,
  height = 12,
}: {
  parts: { label: string; cents: number }[];
  height?: number;
}) {
  const total = parts.reduce((sum, p) => sum + Math.max(0, p.cents), 0);
  return (
    <div
      style={{
        display: "flex",
        width: "100%",
        height,
        borderRadius: height / 2,
        overflow: "hidden",
        background: "#E3E3E3",
      }}
      aria-hidden="true"
    >
      {total > 0 &&
        parts.map((p, i) => (
          <div
            key={i}
            title={p.label}
            style={{
              width: `${(Math.max(0, p.cents) / total) * 100}%`,
              background: shareColor(i),
              transition: "width 200ms ease",
            }}
          />
        ))}
    </div>
  );
}

/** Petit carré de couleur pour la légende. */
export function ShareDot({ index }: { index: number }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: 10,
        height: 10,
        borderRadius: 3,
        background: shareColor(index),
        flexShrink: 0,
      }}
    />
  );
}
