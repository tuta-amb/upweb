import { execFileSync, spawnSync } from "node:child_process";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
const packages = ["@fontsource/ibm-plex-sans", "replaywebpage"];
const assetLockBlock = /^"?(?:@fontsource\/ibm-plex-sans|replaywebpage)@/;

function viewerDependencies(ref) {
  const manifest = JSON.parse(git("show", `${ref}:package.json`));
  const lock = git("show", `${ref}:yarn.lock`);
  // Bun copies the npm packages' prebuilt files, not their transitive dependencies.
  const entries = lock.match(/^[^\s#][^\n]*:\n(?:[ \t][^\n]*\n)*/gm) ?? [];
  const resolutions = Object.entries(manifest.resolutions ?? {})
    .filter(([key]) => packages.some((name) => key.includes(name)))
    .sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify({
    build: manifest.scripts?.["build:viewer"],
    // The viewer menu shows this number.
    version: manifest.version,
    packages: packages.map((name) => manifest.dependencies?.[name] ?? manifest.devDependencies?.[name]),
    locks: entries.filter((entry) => assetLockBlock.test(entry)),
    resolutions,
  });
}

const [base, head] = process.argv.slice(2);
if (![base, head].every((ref) => /^[0-9a-f]{40}$/.test(ref ?? ""))) {
  throw new Error("Expected the before and after Git commit SHAs.");
}

if (base === "0".repeat(40)) {
  console.log("true");
} else {
  const files = spawnSync("git", ["diff", "--quiet", base, head, "--", "viewer/", "static/upweb.css", "copy/", "tests/replay-reload-browser.mjs"]);
  if (files.status !== 0 && files.status !== 1) {
    throw new Error(files.error?.message ?? files.stderr.toString());
  }
  console.log(files.status === 1 || viewerDependencies(base) !== viewerDependencies(head));
}
