-- Backfill analytics_hourly from existing analytics data.
-- Run by setup-analytics-rollups.sh after it has emptied analytics_hourly, when
-- analytics_rollup_markers has no completed marker for the hourly rollup. The
-- marker covers both statements in this file.

-- Backfill last 90 days of hourly data
INSERT INTO analytics_hourly (app_id, blog_id, hour, views, unique_visitors, returning_visitors, bounce_visitors)
SELECT
    app_id,
    blog_id,
    toStartOfHour(event_timestamp) as hour,
    count() as views,
    uniqCombined64State(endpoint_id) as unique_visitors,
    uniqCombined64StateIf(endpoint_id, endpoint_sessions > 1) as returning_visitors,
    uniqCombined64StateIf(endpoint_id, endpoint_views < 2) as bounce_visitors
FROM analytics
WHERE event_type = 'pageView' AND event_timestamp >= now() - INTERVAL 90 DAY
GROUP BY app_id, blog_id, hour;

-- Backfill engaged rollups from any existing delta rows (no-op on
-- installations that predate engaged tracking).
INSERT INTO analytics_hourly (app_id, blog_id, hour, engaged_ms, engaged_reads, engaged_sessions)
SELECT
    app_id,
    blog_id,
    toStartOfHour(event_timestamp) as hour,
    sum(metrics['engaged']) as engaged_ms,
    uniqCombined64State(page_session_id) as engaged_reads,
    uniqCombined64State(session_id) as engaged_sessions
FROM analytics
WHERE event_type = '_session.stop' AND metrics['engaged'] > 0 AND event_timestamp >= now() - INTERVAL 90 DAY
GROUP BY app_id, blog_id, hour;
