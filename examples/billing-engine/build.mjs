import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { bundle } from "./bundle.mjs";

mkdirSync("dist", { recursive: true });
writeFileSync(
  "dist/billing-engine.mjs",
  bundle((path) => readFileSync(path, "utf8")),
);
