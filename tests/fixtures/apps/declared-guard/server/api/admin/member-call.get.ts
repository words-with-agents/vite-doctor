import { auth } from "../../utils/auth";

export default defineEventHandler(async (event) => {
  await auth.requireAdmin(event);
  return useStorage("data").getItem("audit");
});
