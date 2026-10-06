import { defineConfig } from "vite";
import { api } from "./server/api.ts";

// The local server: the page, plus /api for the catalog, documents and the AI.
export default defineConfig({
  plugins: [api()],
  server: { watch: { ignored: ["**/.data/**"] } },
});
