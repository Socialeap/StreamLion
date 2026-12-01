-- Use the existing goodwill allocation ledger for live briefs.
-- Keep the legacy starter/cash split valid for deployments serving older code.
DROP TRIGGER streamlion_brief_reserve_v1;
DROP TRIGGER streamlion_brief_debit_v1;
DROP TRIGGER streamlion_brief_return_v1;

CREATE TRIGGER streamlion_brief_reserve_v2 BEFORE INSERT ON streamlion_brief_jobs_v1 BEGIN
  SELECT CASE WHEN NEW.state!='pending' OR NEW.result IS NOT NULL OR NOT EXISTS(
    SELECT 1 FROM streamlion_brief_policy_v1 p
    JOIN streamlion_credit_wallets_v1 w ON w.mode=p.mode AND w.google_subject=NEW.google_subject
    LEFT JOIN streamlion_promotional_wallets_v1 s ON s.mode=w.mode AND s.google_subject=w.google_subject
    LEFT JOIN streamlion_goodwill_available_v1 g ON NEW.mode='live' AND g.mode=w.mode AND g.google_subject=w.google_subject
    WHERE p.mode=NEW.mode AND p.active=1 AND p.reserve_micros=NEW.reserve_micros AND p.price_micros=NEW.price_micros
    AND NEW.price_micros>=NEW.reserve_micros AND w.balance_micros>=0 AND w.balance_micros>=NEW.purchased
    AND NEW.promotional IN (
      MIN(NEW.price_micros,COALESCE(s.balance_micros,0)),
      MIN(NEW.price_micros,COALESCE(s.balance_micros,0)+COALESCE(g.balance_micros,0))
    )
    AND (SELECT COUNT(*) FROM streamlion_brief_jobs_v1 WHERE mode=NEW.mode AND google_subject=NEW.google_subject AND created_at>NEW.created_at-86400000)<10
    AND (SELECT COUNT(*) FROM streamlion_brief_jobs_v1 WHERE mode=NEW.mode AND created_at>=NEW.created_at-NEW.created_at%86400000)<p.daily_requests
    AND (SELECT COALESCE(SUM(reserve_micros),0) FROM streamlion_brief_jobs_v1 WHERE mode=NEW.mode AND created_at>=NEW.created_at-NEW.created_at%86400000)+NEW.reserve_micros<=p.daily_budget_micros
    AND (SELECT COALESCE(SUM(reserve_micros),0) FROM streamlion_brief_jobs_v1 WHERE mode=NEW.mode)+NEW.reserve_micros<=p.total_budget_micros
  ) THEN RAISE(ABORT,'brief_capacity') END;
END;

CREATE TRIGGER streamlion_brief_debit_v2 AFTER INSERT ON streamlion_brief_jobs_v1 BEGIN
  INSERT INTO streamlion_goodwill_allocations_v1
  SELECT NEW.mode,NEW.google_subject,'brief',NEW.request_id,id,
    MIN(remaining_micros,promo_shortfall-prior),'reserved'
  FROM (
    SELECT g.id,b.remaining_micros,
      COALESCE(SUM(b.remaining_micros) OVER(ORDER BY g.created_at,g.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),0) AS prior,
      NEW.promotional-COALESCE(s.balance_micros,0) AS promo_shortfall
    FROM streamlion_admin_grants_v1 g
    JOIN streamlion_admin_grant_balances_v1 b ON b.grant_id=g.id
    LEFT JOIN streamlion_promotional_wallets_v1 s ON s.mode=g.mode AND s.google_subject=g.google_subject
    WHERE NEW.mode='live' AND g.mode=NEW.mode AND g.google_subject=NEW.google_subject AND b.remaining_micros>0
  )
  WHERE promo_shortfall>prior;

  SELECT CASE WHEN COALESCE((SELECT SUM(amount_micros)
    FROM streamlion_goodwill_allocations_v1
    WHERE mode=NEW.mode AND google_subject=NEW.google_subject AND kind='brief' AND request_id=NEW.request_id),0)
    !=MAX(0,NEW.promotional-COALESCE((SELECT balance_micros FROM streamlion_promotional_wallets_v1
      WHERE mode=NEW.mode AND google_subject=NEW.google_subject),0))
    THEN RAISE(ABORT,'brief_funding_incomplete') END;

  UPDATE streamlion_credit_wallets_v1 SET balance_micros=balance_micros-NEW.purchased
    WHERE mode=NEW.mode AND google_subject=NEW.google_subject;
  UPDATE streamlion_promotional_wallets_v1 SET balance_micros=balance_micros-MIN(NEW.promotional,balance_micros)
    WHERE mode=NEW.mode AND google_subject=NEW.google_subject;
END;

CREATE TRIGGER streamlion_brief_finish_v2 AFTER UPDATE OF state ON streamlion_brief_jobs_v1
WHEN OLD.state='pending' AND NEW.state IN ('complete','failed') BEGIN
  UPDATE streamlion_goodwill_allocations_v1 SET state=NEW.state
    WHERE mode=OLD.mode AND google_subject=OLD.google_subject AND kind='brief'
      AND request_id=OLD.request_id AND state='reserved';
  UPDATE streamlion_credit_wallets_v1 SET balance_micros=balance_micros+OLD.purchased
    WHERE NEW.state='failed' AND mode=OLD.mode AND google_subject=OLD.google_subject;
  UPDATE streamlion_promotional_wallets_v1 SET balance_micros=balance_micros+OLD.promotional-COALESCE((
      SELECT SUM(amount_micros) FROM streamlion_goodwill_allocations_v1
      WHERE mode=OLD.mode AND google_subject=OLD.google_subject AND kind='brief' AND request_id=OLD.request_id
    ),0)
    WHERE NEW.state='failed' AND mode=OLD.mode AND google_subject=OLD.google_subject
      AND NOT EXISTS(SELECT 1 FROM streamlion_starter_grants_v1 WHERE mode=OLD.mode AND google_subject=OLD.google_subject AND revoked=1);
END;
