#!/bin/sh
# Test stand-in for clickhouse-client, placed first on PATH inside the
# ClickHouse container. E2E_STUB_INTERRUPT names where to stop. For `daily` or
# `hourly`, the stub runs only the first statement of that rollup's backfill
# file with the real client and then fails, as if the client had been
# interrupted part way. For `views`, it runs the whole file that creates the
# rollup tables and views and then fails. Every other call goes straight to the
# real client.

real=/usr/bin/clickhouse-client
stop_at=${E2E_STUB_INTERRUPT:-hourly}
whole_file=
case "$stop_at" in
	views)
		target=create-analytics-materialized-views.sql
		whole_file=1
		;;
	*)
		target=backfill-analytics-$stop_at.sql
		;;
esac

interrupt=
first_statement=
previous=
count=$#
while [ "$count" -gt 0 ]; do
	argument=$1
	shift
	count=$((count - 1))
	if [ "$previous" = --queries-file ]; then
		case "$argument" in
			*/$target)
				interrupt=1
				if [ -z "$whole_file" ]; then
					first_statement=$(mktemp)
					sed '/;/q' "$argument" > "$first_statement"
					previous=$argument
					argument=$first_statement
					set -- "$@" "$argument"
					continue
				fi
				;;
		esac
	fi
	previous=$argument
	set -- "$@" "$argument"
done

if [ -z "$interrupt" ]; then
	exec "$real" "$@"
fi

"$real" "$@" || exit 1
rm -f "$first_statement"
echo "clickhouse-client stub: stopped at $stop_at" >&2
exit 1
