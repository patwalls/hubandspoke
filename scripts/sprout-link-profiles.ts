/**
 * Review (and optionally apply) the Sprout Social profile → account links that
 * the `sprout-metrics-sync` task makes on each run. Read-only against Sprout.
 *
 *   npx tsx --env-file=.env.local scripts/sprout-link-profiles.ts            (dry run)
 *   npx tsx --env-file=.env.local scripts/sprout-link-profiles.ts --apply
 *   npx tsx --env-file=.env.local scripts/sprout-link-profiles.ts --apply --sync   (also pull metrics)
 *
 * Needs SPROUT_SOCIAL_API_KEY (heroku config:get SPROUT_SOCIAL_API_KEY --app hubandspoke).
 */

const apply = process.argv.includes("--apply");
const sync = process.argv.includes("--sync");

async function main() {
  const { linkSproutProfiles, syncSproutMetrics } = await import("../src/lib/services/sprout-metrics-sync");
  const report = await linkSproutProfiles({ dryRun: !apply });
  console.log(`${apply ? "Linked" : "Would link"} ${report.linked.length}; already linked ${report.alreadyLinked}; unmatched ${report.unmatched.length}\n`);
  for (const l of report.linked) console.log(`  LINK  ${l.network.padEnd(22)} ${String(l.sproutName).padEnd(32)} → @${l.handle} (${l.via})`);
  for (const u of report.unmatched) console.log(`  --    ${u.network.padEnd(22)} ${String(u.sproutName)}`);
  if (!apply) return console.log("\nDry run — add --apply.");
  if (sync) {
    const r = await syncSproutMetrics();
    console.log(`\nsync: ${JSON.stringify(r)}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
