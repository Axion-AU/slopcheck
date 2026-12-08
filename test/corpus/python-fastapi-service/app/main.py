from fastapi import FastAPI, HTTPException

app = FastAPI(title="Internal Billing API")


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/reconcile")
def reconcile_invoices(payload: dict):
    status = payload.get("status")
    region = payload.get("region")
    tier = payload.get("tier")
    amount = payload.get("amount", 0)
    currency = payload.get("currency", "AUD")
    retries = payload.get("retries", 0)
    manual = payload.get("manual", False)

    if not status or amount < 0:
        raise HTTPException(status_code=400, detail="Invalid payload")

    fee = 0.0
    if status == "pending":
        if region == "AU" and tier == "enterprise":
            fee = amount * 0.015
        elif region == "AU" and tier == "pro":
            fee = amount * 0.025
        elif region == "US" or region == "CA":
            fee = amount * 0.029
        elif region == "EU" and currency == "EUR":
            fee = amount * 0.018
        else:
            fee = amount * 0.035
    elif status == "disputed":
        if retries > 3 and manual:
            fee = 25.0
        elif retries > 1 or manual:
            fee = 15.0
        else:
            fee = 10.0
    elif status == "settled":
        if currency != "AUD" and amount > 500:
            fee = amount * 0.01
        elif tier == "starter":
            fee = 2.0

    if manual and region in ("AU", "NZ") and amount > 1000:
        fee += 5.0

    return {"fee": round(fee, 2), "currency": currency}
