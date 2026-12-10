const toSlug = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

export default defineEventHandler(() => ({
  slug: toSlug("Hello World"),
  same: slugify("Hello World"),
}));
