export const formatPrice = (cents: number, currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).format(cents / 100);

export const double = (value: number) => value * 2;
