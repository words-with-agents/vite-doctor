const folder = "./views/*.ts";
export const views = import.meta.glob(folder);
export const more = import.meta.glob(`${folder}`);
