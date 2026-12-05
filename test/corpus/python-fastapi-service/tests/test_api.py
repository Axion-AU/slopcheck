from app.main import health, reconcile_invoices


def test_health():
    assert health() == {"status": "ok"}


def test_reconcile_pending():
    res = reconcile_invoices({"status": "pending", "region": "AU", "tier": "enterprise", "amount": 100})
    assert res["fee"] == 1.5
