// Package batch plays bots over many seeds and summarizes the results
// (docs/design/prototype-spec.md §6.1 "数千シードをまとめて回し、ボットごとの
// 中央値とぶれを表にする仕組み", docs/architecture/0002 §7.4).
//
// A Config says what to run: the bots, the seed range, the bot seed base,
// and the run setup (plus optional searched FixedSetup and FixedScript for
// bots.KindFixed). People and CI give the same Config, from flags or a
// file (configs/). Execute plays every (seed, bot) pair, in parallel, and
// returns the runs ordered by seed and then by the bots' order in the
// Config, so the number of workers cannot change the output. WriteRuns
// writes them as JSON Lines, Summarize and WriteSummary give the median and
// spread per bot, and WriteTable prints the same summary for people.
//
// BuildBreakdown and WriteBreakdown report a single run's numerical
// breakdown: score by source, destroyed nests and mid-bosses with times,
// loot earned and spent per node, and accepted commands per minute (§6.1).
//
// SearchFixed performs reproducible search for the fixed-script bot's
// loadout and FixedScript over a training seed range (§6.1, §6.3), and
// RunMemorization runs the §7.2 cross-seed replay test of absolute-coordinate
// command logs. Judge and WriteJudgment give the two-bot judgment (#20),
// while JudgeStage1 and WriteStage1Judgment evaluate all seven stage 1
// pass conditions plus per-bot attack/defend metrics (#22).
//
// Play plays one run. The run seed goes to the core only; the bot gets the
// run setup and its own bot seed (BotSeed, which does not depend on the run
// seed), never the run seed
// (.agents/rules/02-simulation-core.md §1). Each tick the bot reads the
// View at the start of the tick, and its commands are applied at that same
// tick (0002 §7.3). Replaying a run's (bot, seed, bot seed, setup) with
// Play, or its recorded input log with core.Run, gives the same result.
//
// Nothing written depends on the wall clock or the machine. The output
// records the configuration and the code version given by the caller, so
// any run can be replayed. The rules version (#29) and the content hash
// (#31) are added to the header when they exist.
package batch
