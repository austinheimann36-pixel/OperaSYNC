import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keyFile = process.argv[2];
const repository = process.argv[3] || "austinheimann36-pixel/OperaSYNC";
if (!keyFile) {
  console.error("Usage: npm run updater:configure -- ~/.tauri/operasync.key.pub [owner/repository]");
  process.exit(2);
}
const pubkey = readFileSync(resolve(keyFile), "utf8").trim();
if (!pubkey || pubkey.includes("PRIVATE") || pubkey.length < 40) {
  throw new Error("The public key file does not look like a Tauri updater public key. Use the .pub file, never the private .key file.");
}
const [owner, repo] = repository.split("/");
if (!owner || !repo || repository.includes("..")) throw new Error("Repository must use owner/name form.");
const configPath = resolve(root, "src-tauri/tauri.conf.json");
const config = JSON.parse(readFileSync(configPath, "utf8"));
config.plugins ??= {};
config.plugins.updater = {
  pubkey,
  endpoints: [`https://github.com/${owner}/${repo}/releases/latest/download/latest.json`],
};
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
console.log(`Configured signed updater feed for https://github.com/${repository}/releases/latest/download/latest.json`);
console.log("Only the public key was written to the app configuration. Keep the private key outside the project.");
