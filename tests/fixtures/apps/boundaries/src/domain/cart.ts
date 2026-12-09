import { formatPrice } from "../ui/format";

export const total = (prices: number[]) => formatPrice(prices.reduce((sum, n) => sum + n, 0));
