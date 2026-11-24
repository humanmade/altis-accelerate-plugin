#!/bin/sh
# Creates the analytics rollup tables and materialized views, then makes sure
# each rollup table is filled from the raw analytics table. Runs inside the
# ClickHouse container and is safe to run repeatedly. ANALYTICS_DATABASE picks
# the database, which is `default` if it is not set.
#
# Progress is kept in analytics_rollup_markers, as a `started` and a
# `completed` row per rollup. Before the tables are created, a rollup table
# that does not exist yet gets a `started` row, so a run that stops after
# creating it is finished by the next run. Once the views are created, each
# rollup is planned before any table is emptied:
#
# 1. With a `completed` row, nothing is done.
# 2. With a `started` row, an earlier rebuild did not finish, so it is rebuilt.
# 3. A table with rows and no row of either kind was filled before rows were
#    kept. It is adopted: a `completed` row is added and the table is left as
#    it is.
# 4. Otherwise the table is empty, so a `started` row is added and it is
#    rebuilt.
#
# A rebuild empties the rollup table, runs its backfill file and then adds the
# `completed` row, so a run that stops part way is redone by the next one.
#
# An event that arrives while a rollup is being rebuilt can be counted twice:
# once by the materialized view and once by the backfill. That can only happen
# in a run that rebuilds that rollup.

set -e

DB="${ANALYTICS_DATABASE:-default}"

ch() {
	clickhouse-client --database "$DB" "$@"
}

# The checks below stop the script if ClickHouse can't answer, rather than
# reading that as "no marker", "no table" or "no rows".
marker_exists() {
	count=$(ch --query "SELECT count() FROM analytics_rollup_markers WHERE rollup = '$1' AND state = '$2'") || exit 1
	[ "$count" != 0 ]
}

has_rows() {
	count=$(ch --query "SELECT count() FROM (SELECT 1 FROM analytics_$1 LIMIT 1)") || exit 1
	[ "$count" != 0 ]
}

add_marker() {
	ch --query "INSERT INTO analytics_rollup_markers (rollup, state) VALUES ('$1', '$2')"
}

# A rollup table that doesn't exist yet needs a rebuild, even if an earlier
# run completed one before the table was dropped.
mark_if_missing() {
	existing=$(ch --query "EXISTS TABLE analytics_$1") || exit 1
	if [ "$existing" = 0 ]; then
		ch --mutations_sync=2 --query "ALTER TABLE analytics_rollup_markers DELETE WHERE rollup = '$1' AND state = 'completed'"
		if ! marker_exists "$1" started; then
			add_marker "$1" started
		fi
	fi
}

# Sets `action` to `skip` or `rebuild`, adding the marker the plan calls for.
plan() {
	if marker_exists "$1" completed; then
		action=skip
	elif marker_exists "$1" started; then
		action=rebuild
	elif has_rows "$1"; then
		add_marker "$1" completed
		action=skip
	else
		add_marker "$1" started
		action=rebuild
	fi
}

rebuild() {
	ch --query "TRUNCATE TABLE analytics_$1"
	ch --queries-file "/.setup/backfill-analytics-$1.sql"
	add_marker "$1" completed
}

ch --query "CREATE TABLE IF NOT EXISTS analytics_rollup_markers (
	rollup String,
	state String,
	at DateTime DEFAULT now()
) ENGINE = MergeTree
ORDER BY (rollup, state)"

mark_if_missing daily
mark_if_missing hourly

ch --queries-file /.setup/create-analytics-materialized-views.sql

plan daily
daily_action=$action
plan hourly
hourly_action=$action

if [ "$daily_action" = rebuild ]; then
	rebuild daily
fi

if [ "$hourly_action" = rebuild ]; then
	rebuild hourly
fi
