export default defineEventHandler(async (event) => {
  await requireAdmin(event);
  return useStorage("data").getItem("users");
});
