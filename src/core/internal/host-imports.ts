export type HostImportResolver = (
  source: string,
  importer: string,
  kind?: "worker" | "dynamic-import" | "type-only",
) => Promise<string | undefined>;

export const hostImportResolvers = new WeakMap<object, HostImportResolver>();
