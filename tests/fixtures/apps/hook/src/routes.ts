const folder = "./pages/*.ts";
export const pages = import.meta.glob(folder);
