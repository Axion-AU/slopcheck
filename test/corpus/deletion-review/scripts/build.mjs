import { copyFile } from "node:fs/promises";

await copyFile("src/search-results.ts", "public/search-results.ts");
