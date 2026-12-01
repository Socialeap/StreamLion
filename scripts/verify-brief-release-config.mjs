import { unstable_readConfig } from "wrangler";

const { vars } = unstable_readConfig({
  config: "wrangler.jsonc",
  env: "production",
});

for (const key of [
  "ENABLE_BRIEF_IMPORT",
  "STREAMLION_BRIEF_IMPORT_COST_APPROVED",
]) {
  if (vars[key] !== "true")
    throw new Error(`Production brief preparation requires ${key}=true.`);
}
