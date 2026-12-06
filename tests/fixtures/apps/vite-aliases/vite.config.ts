import { fileURLToPath, URL } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [vue()],
  resolve: {
    tsconfigPaths: true,
    alias: [{ find: "~", replacement: fileURLToPath(new URL("./src/lib", import.meta.url)) }],
  },
});
