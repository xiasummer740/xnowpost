import fs from "fs-extra";
const f = "E:/software/FoxProfile/camoufox_data/INS02/fingerprint.json";
const raw = fs.readFileSync(f, "utf8");
for (const k of ["locale", "timezone", "geolocation", "acceptLanguage"]) {
  const m = raw.match(new RegExp(`"${k}"\\s*:\\s*("[^"]*"|\\{[^}]*\\})`));
  if (m) console.log(`  ${k}: ${m[1].slice(0, 80)}`);
}
