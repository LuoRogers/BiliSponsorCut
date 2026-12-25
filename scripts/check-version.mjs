import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = path.join(root, "package.json");
const manifestPath = path.join(root, "public", "manifest.json");

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

const errors = [];
const semverRe = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

if (!semverRe.test(pkg.version)) {
  errors.push(`package.json version "${pkg.version}" is not valid SemVer`);
}
if (!semverRe.test(manifest.version)) {
  errors.push(`public/manifest.json version "${manifest.version}" is not valid SemVer`);
}
if (pkg.version !== manifest.version) {
  errors.push(
    `Version mismatch: package.json (${pkg.version}) != public/manifest.json (${manifest.version})`
  );
}

const rawTag = process.argv[2]?.trim();
if (rawTag) {
  const tagVersion = rawTag.replace(/^v/, "");
  if (tagVersion !== pkg.version) {
    errors.push(
      `Tag mismatch: git tag (${rawTag}) expects ${tagVersion}, but package.json/manifest.json is ${pkg.version}`
    );
  }
}

if (errors.length > 0) {
  for (const err of errors) {
    console.error(`[version:check] ERROR: ${err}`);
  }
  process.exit(1);
}

console.log(
  `[version:check] OK: v${pkg.version} (package.json === public/manifest.json${rawTag ? ` === ${rawTag}` : ""})`
);
