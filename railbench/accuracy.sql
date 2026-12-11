-- Pass a database-generated timestamp from before the isolated mixed workload.
WITH cohort AS (
  SELECT b.id, b.fault, b.http_status, p.paid_at, t.issued_at, v.detected_at
  FROM bookings b
  LEFT JOIN payments p ON p.booking_id=b.id
  LEFT JOIN tickets t ON t.booking_id=b.id
  LEFT JOIN violations v ON v.booking_id=b.id
  WHERE b.booked_at >= :'since'::timestamptz AND b.fault IN ('normal','missing-ticket')
), scored AS (
  SELECT *,
    (paid_at IS NOT NULL AND (issued_at IS NULL OR issued_at > paid_at+interval '3 seconds')) AS actual,
    detected_at IS NOT NULL AS detected
  FROM cohort
)
SELECT count(*) AS bookings,
  count(*) FILTER (WHERE http_status=200) AS http_200,
  count(*) FILTER (WHERE issued_at IS NOT NULL) AS issued_tickets,
  count(*) FILTER (WHERE actual AND detected) AS true_positives,
  count(*) FILTER (WHERE NOT actual AND detected) AS false_positives,
  count(*) FILTER (WHERE actual AND NOT detected) AS false_negatives,
  round(100.0*count(*) FILTER (WHERE actual AND detected)/nullif(count(*) FILTER (WHERE detected),0),2) AS precision_percent,
  round(100.0*count(*) FILTER (WHERE actual AND detected)/nullif(count(*) FILTER (WHERE actual),0),2) AS recall_percent,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY extract(epoch FROM detected_at-paid_at-interval '3 seconds'))
    FILTER (WHERE actual AND detected))::numeric,3) AS p95_seconds_after_deadline
FROM scored;
