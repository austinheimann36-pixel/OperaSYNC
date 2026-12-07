import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync, chmodSync, unlinkSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "src-tauri/updater/OperaSYNCUpdater.swift");
const resources = resolve(root, "src-tauri/resources");
const output = resolve(resources, "OperaSYNCUpdater");

if (process.platform !== "darwin") {
  console.log("Skipping the AppKit updater helper: it is compiled on macOS release builders.");
  process.exit(0);
}
if (!existsSync(source)) throw new Error(`Updater source is missing: ${source}`);
mkdirSync(resources, { recursive: true });
const sdk = spawnSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], { encoding: "utf8" });
if (sdk.status !== 0) throw new Error(`Could not locate the macOS SDK: ${sdk.stderr}`);
const sdkPath = sdk.stdout.trim();
const temporary = ["arm64", "x86_64"].map((arch) => resolve(resources, `OperaSYNCUpdater.${arch}`));
for (const [index, arch] of ["arm64", "x86_64"].entries()) {
  const result = spawnSync("xcrun", [
    "swiftc", "-O", "-target", `${arch}-apple-macosx12.0`, "-sdk", sdkPath,
    "-framework", "AppKit", "-framework", "AVFoundation", source,
    "-o", temporary[index],
  ], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`Could not compile the ${arch} OperaSYNC updater helper.`);
}
if (existsSync(output)) unlinkSync(output);
const lipo = spawnSync("xcrun", ["lipo", "-create", ...temporary, "-output", output], { stdio: "inherit" });
if (lipo.status !== 0) throw new Error("Could not create a Universal AppKit updater helper.");
for (const path of temporary) unlinkSync(path);
chmodSync(output, 0o755);
console.log(`Built universal updater helper: ${output}`);
