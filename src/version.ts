import { readFileSync } from "node:fs";

/** package.json is the only version source for builds, protocol and installers. */
export const PACKAGE_VERSION: string = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
