const folder = "./views/*.ts";
export const views = import.meta.glob(folder);
export const label = 1 as unknown as string;
