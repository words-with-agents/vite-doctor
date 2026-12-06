export function useCart() {
  const items = useState<string[]>("cart", () => []);
  return { items, total: computed(() => items.value.length * 10) };
}
