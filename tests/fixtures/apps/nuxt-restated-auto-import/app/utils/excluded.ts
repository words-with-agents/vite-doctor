const money = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);

export const excludedLabel = (cents: number) => money(cents, "EUR");
