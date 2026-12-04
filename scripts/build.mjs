import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";

await mkdir("public", { recursive: true });
await copyFile("src/analysis.js", "public/analysis.js");

// The page imports the analysis module from the deployed root. Enforce that at
// build time so a local edit that points at ../src/ cannot ship a broken import.
const appPath = "public/app.js";
const app = await readFile(appPath, "utf8");
const fixed = app.replace(/from\s+["'](?:\.\.\/)?src\/analysis\.js["']/g, 'from "./analysis.js"');
if (fixed !== app) await writeFile(appPath, fixed);

console.log("built: public/analysis.js and public/app.js import path");
