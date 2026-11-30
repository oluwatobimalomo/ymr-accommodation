export function periodChange(current: number, previous: number) {
  if (previous === 0) {
    return { direction: current === 0 ? "flat" as const : "up" as const, label: current === 0 ? "No change from previous period" : "New activity this period" };
  }
  const percent = Math.round(((current - previous) / Math.abs(previous)) * 100);
  return {
    direction: percent > 0 ? "up" as const : percent < 0 ? "down" as const : "flat" as const,
    label: `${percent > 0 ? "+" : ""}${percent}% vs previous period`,
  };
}
