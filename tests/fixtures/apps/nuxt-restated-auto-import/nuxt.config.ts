export default defineNuxtConfig({
  extends: ["./layers/base"],
  imports: { transform: { exclude: [/excluded\.ts$/] } },
});
