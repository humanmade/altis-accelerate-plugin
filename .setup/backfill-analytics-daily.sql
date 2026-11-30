-- Backfill analytics_daily from existing analytics data.
-- Run by setup-analytics-rollups.sh after it has emptied analytics_daily, when
-- analytics_rollup_markers has no completed marker for the daily rollup.

-- ============================================
-- BACKFILL EXISTING DATA
-- ============================================
-- Populates analytics_daily from all existing analytics data.
-- Note: This can take time on large tables.

INSERT INTO analytics_daily
SELECT
    app_id,
    blog_id,
    toDate(event_timestamp) as day,
    count() as views,
    uniqCombined64State(endpoint_id) as unique_visitors,
    uniqCombined64StateIf(endpoint_id, endpoint_sessions > 1) as returning_visitors,
    uniqCombined64StateIf(endpoint_id, endpoint_views < 2) as bounce_visitors
FROM analytics
WHERE event_type = 'pageView'
GROUP BY app_id, blog_id, day;
