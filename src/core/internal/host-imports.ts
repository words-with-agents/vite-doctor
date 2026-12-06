export type HostImportResolver = (
  source: string,
  importer: string,
  kind?: "worker",
) => Promise<string | undefined>;

export const hostImportResolvers = new WeakMap<object, HostImportResolver>();
