import { fileURLToPath } from "node:url";

import { defineConfig } from "vite";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  build: { rolldownOptions: { input: [page("index.html"), page("details.html")] } },
});
