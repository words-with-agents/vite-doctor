import { total } from "../domain/cart";

export const render = (prices: number[]) => `<p>${total(prices)}</p>`;
