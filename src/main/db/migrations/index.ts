import initial from './001_initial.sql?raw'
import rulesSql from './002_rules.sql?raw'
import statsSql from './003_stats.sql?raw'
import projectionsSql from './004_projections.sql?raw'
import expertsSql from './005_experts.sql?raw'
import matchupsSql from './006_matchups.sql?raw'
import injurySql from './007_injury.sql?raw'
import rosSnapshotsSql from './008_ros_snapshots.sql?raw'
import waiversSql from './009_waivers.sql?raw'
import sleeperStatsSql from './010_sleeper_stats.sql?raw'
import statsViewsSql from './011_stats_views.sql?raw'
import askExamplesSql from './012_ask_examples.sql?raw'
import askThreadsSql from './013_ask_threads.sql?raw'
import askWriterSql from './014_ask_writer.sql?raw'
import playoffsSql from './015_playoffs.sql?raw'

export interface Migration {
  version: number
  name: string
  sql: string
}

export const migrations: Migration[] = [
  { version: 1, name: 'initial', sql: initial },
  { version: 2, name: 'rules', sql: rulesSql },
  { version: 3, name: 'stats', sql: statsSql },
  { version: 4, name: 'projections', sql: projectionsSql },
  { version: 5, name: 'experts', sql: expertsSql },
  { version: 6, name: 'matchups', sql: matchupsSql },
  { version: 7, name: 'injury', sql: injurySql },
  { version: 8, name: 'ros_snapshots', sql: rosSnapshotsSql },
  { version: 9, name: 'waivers', sql: waiversSql },
  { version: 10, name: 'sleeper_stats', sql: sleeperStatsSql },
  { version: 11, name: 'stats_views', sql: statsViewsSql },
  { version: 12, name: 'ask_examples', sql: askExamplesSql },
  { version: 13, name: 'ask_threads', sql: askThreadsSql },
  { version: 14, name: 'ask_writer', sql: askWriterSql },
  { version: 15, name: 'playoffs', sql: playoffsSql }
]
