function internalLabel(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "_");
}

export { internalLabel as renamedLabel };
