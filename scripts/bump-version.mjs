import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkgPath = path.join(root, "package.json");
const lockPath = path.join(root, "package-lock.json");
const manifestPath = path.join(root, "public", "manifest.json");

const target = process.argv[2]?.trim();
const allowed = ["patch", "minor", "major"];
const semverRe = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

if (!target || (!allowed.includes(target) && !semverRe.test(target))) {
  console.error("Usage: node scripts/bump-version.mjs <patch|minor|major|X.Y.Z>");
  process.exit(1);
}

function bumpSemver(current, kind) {
  if (semverRe.test(kind)) return kind;
  const base = current.split("-")[0];
  const [maj, min, pat] = base.split(".").map(Number);
  if (kind === "major") return `${maj + 1}.0.0`;
  if (kind === "minor") return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
const oldVersion = pkg.version;
const nextVersion = bumpSemver(oldVersion, target);

pkg.version = nextVersion;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

if (fs.existsSync(lockPath)) {
  const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
  lock.version = nextVersion;
  if (lock.packages?.[""]) {
    lock.packages[""].version = nextVersion;
  }
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`, "utf8");
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
manifest.version = nextVersion;
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

execSync("node scripts/check-version.mjs", { cwd: root, stdio: "inherit" });

console.log(`\nBumped version: ${oldVersion} -> ${nextVersion}`);
console.log("Next steps:");
console.log(`  1. Update CHANGELOG.md for v${nextVersion}`);
console.log(`  2. git add package.json package-lock.json public/manifest.json CHANGELOG.md`);
console.log(`  3. git commit -m "chore(release): v${nextVersion}"`);
console.log(`  4. git tag v${nextVersion} && git push origin main --tags`);
