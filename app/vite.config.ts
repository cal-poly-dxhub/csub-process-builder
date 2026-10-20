import { defineConfig } from "vite";
import { api } from "./server/api.ts";

// The local server: the page, plus /api for the catalog, documents and the AI.
export default defineConfig({
  plugins: [api()],
  // amazon-cognito-identity-js reaches for Node's `global`.
  define: { global: "globalThis" },
  server: { watch: { ignored: ["**/.data/**"] } },
});
