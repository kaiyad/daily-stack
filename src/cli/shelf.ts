import { pool, query } from "../lib/db";
import { log } from "../lib/log";
import { buildShelf } from "../pipeline/shelf";
import { currentShelfDate, isFriday } from "../lib/shelf";
import { isValidYmd } from "../lib/dates";

/**
 * Writes a draft for every scheduled date from this week on that has no piece
 * yet, so the weekly job has something banked to publish and never depends on
 * a model being reachable on the day. One failure does not stop the rest.
 */
async function buildAhead(rebuild: boolean): Promise<number> {
  const dates = await query<{ d: string }>(
    `select to_char(scheduled_date, 'YYYY-MM-DD') as d from books
      where scheduled_date is not null and scheduled_date >= $1
      order by scheduled_date`,
    [currentShelfDate()],
  );

  let failed = 0;
  for (const { d } of dates) {
    try {
      const built = await buildShelf(d, { rebuild });
      if (!built) failed++;
    } catch (err) {
      failed++;
      log.error(`${d}: ${err instanceof Error ? err.message : err}`);
    }
  }

  log.info(`${dates.length - failed}/${dates.length} dates have a piece`);
  return failed;
}

/** The weekly job: write this week's piece and, with --freeze, publish it. */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const freeze = args.includes("--freeze");
  const rebuild = args.includes("--rebuild");

  if (args.includes("--ahead")) {
    const failed = await buildAhead(rebuild);
    await pool.end();
    if (failed) process.exit(1);
    return;
  }

  const at = args.indexOf("--date");
  const date = at === -1 ? currentShelfDate() : args[at + 1];

  if (!date || !isValidYmd(date)) throw new Error(`--date wants YYYY-MM-DD, got ${date}`);
  if (!isFriday(date)) log.warn(`${date} is not a Friday`);

  const built = await buildShelf(date, { freeze, rebuild });
  if (!built) {
    log.warn("nothing built");
    await pool.end();
    process.exit(1);
  }

  log.info(`shelf ${built.shelfDate} ${built.status}: ${built.slug}`);
  await pool.end();
}

main().catch((err) => {
  // An AggregateError - what pg raises when it cannot reach the database -
  // carries its detail in `errors` and leaves `message` empty, so printing the
  // message alone exits 1 with a blank line and nothing to go on.
  const message = err instanceof Error ? err.message : String(err);
  console.error(message || err);
  process.exit(1);
});
