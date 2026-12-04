import { mkdir, copyFile } from "node:fs/promises";

await mkdir("public", { recursive: true });
await copyFile("src/analysis.js", "public/analysis.js");
console.log("built: public/analysis.js");
