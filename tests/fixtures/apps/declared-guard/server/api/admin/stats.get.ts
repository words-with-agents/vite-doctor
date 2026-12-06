export default defineEventHandler(async () => {
  return useStorage("data").getItem("stats");
});
