import { defineConfig } from "vite";

export default defineConfig({
  root: new URL("./src", import.meta.url).pathname,
});
