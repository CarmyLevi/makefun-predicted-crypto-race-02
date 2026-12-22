// Sandbox entrypoint: copy PREDICTED.json byte-identical to output.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const botDir: string = process.env.MAKEFUN_BOT_DIR ?? "/bot";
const outDir: string = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
const src: string = join(botDir, "PREDICTED.json");
const dst: string = join(outDir, "PREDICTED.json");

try {
  const bytes: Buffer = readFileSync(src);
  if (bytes.length === 0) throw new Error("PREDICTED.json is empty");
  mkdirSync(outDir, { recursive: true });
  writeFileSync(dst, bytes);
  const written: Buffer = readFileSync(dst);
  if (!written.equals(bytes)) throw new Error("copied PREDICTED.json differs from source");
  console.log(`main: copied ${bytes.length} bytes to ${dst}`);
} catch (err) {
  console.error(`main: failed to copy PREDICTED.json: ${String(err)}`);
  process.exit(1);
}
