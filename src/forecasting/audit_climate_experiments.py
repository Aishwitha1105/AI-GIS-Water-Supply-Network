"""Read-only reconciliation of the frozen groundwater and demand experiments.

Run from the repository with Python 3.9+:
    python src/forecasting/audit_climate_experiments.py
No database connection, network requests, joblib deserialization or file writes.
This verifies saved result consistency, not real-world forecasting validity.
"""
import argparse
import csv
import hashlib
import json
import math
import sys
from collections import defaultdict
from datetime import date, timedelta
from pathlib import Path

SPLITS = ("validation", "test")
BASE = ("seasonal_naive", "persistence", "xgboost_historical", "xgboost_enso")
CLIMATE_MODELS = BASE + ("xgboost_climate", "xgboost_climate_enso")
DEMAND_MODELS = ("persistence", "seasonal_naive", "historical_xgb", "climate_xgb")
SEASONS = "DJF JFM FMA MAM AMJ MJJ JJA JAS ASO SON OND NDJ".split()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def finite(value, label):
    result = float(value)
    require(math.isfinite(result), f"Non-finite {label}: {value}")
    return result

def close(a, b, label):
    require(math.isclose(a, b, rel_tol=1e-6, abs_tol=1e-7),
            f"{label}: recomputed {a!r}, stored {b!r}")


def read_rows(path, cols):
    with path.open(encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        require(reader.fieldnames is not None and len(set(reader.fieldnames)) == len(reader.fieldnames),
                f"Invalid/duplicate CSV header: {path.name}")
        require(set(cols).issubset(reader.fieldnames), f"Missing columns in {path}: {set(cols)-set(reader.fieldnames)}")
        rows = list(reader)
        require(all(None not in r and all(r[c] is not None for c in cols) for r in rows),
                f"Invalid CSV row width: {path.name}")
        require(bool(rows), f"Empty CSV: {path.name}")
        return rows


def hash_file(path):
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def metrics(pairs):
    n = len(pairs)
    require(n > 0, "No prediction pairs")
    mean = math.fsum(a for a, _ in pairs) / n
    ae = math.fsum(abs(a-p) for a, p in pairs)
    se = math.fsum((a-p)**2 for a, p in pairs)
    variance = math.fsum((a-mean)**2 for a, _ in pairs)
    require(variance > 0, "R2 undefined for constant ground truth")
    return {"samples": n, "mae": ae/n, "rmse": math.sqrt(se/n), "r2": 1-se/variance}


def all_dates(split, monthly):
    year = 2023 if split == "validation" else 2024
    end = 2023 if split == "validation" else 2025
    if monthly:
        return {date(y, m, 1) for y in range(year, end+1) for m in range(1, 13)}
    start, stop = date(year, 1, 1), date(end+1, 1, 1)
    return {start+timedelta(days=i) for i in range((stop-start).days)}


def check_gw(path, cols, districts_expected, label):
    rows = read_rows(path, ["district_name", "month", "period", "groundwater_depth_m", *cols.values()])
    pairs, grid = defaultdict(list), defaultdict(set)
    keys = set()
    for r in rows:
        district, split = r["district_name"], r["period"]
        require(bool(district.strip()) and split in SPLITS, f"{label}: invalid district or period")
        d = date.fromisoformat(r["month"])
        require(d in all_dates(split, True), f"{label}: date outside period: {d}")
        key = district, d
        require(key not in keys, f"{label}: duplicate district/month {key}")
        keys.add(key)
        grid[(district, split)].add(d)
        actual = finite(r["groundwater_depth_m"], "groundwater depth")
        for model, col in cols.items():
            pairs[(split, model)].append((actual, finite(r[col], col)))
    districts = {d for d, _ in grid}
    require(len(districts) == districts_expected, f"{label}: expected {districts_expected} districts, found {len(districts)}")
    for d in districts:
        for split in SPLITS:
            require(grid[(d, split)] == all_dates(split, True), f"{label}: incomplete calendar {d}/{split}")
    return pairs, districts


def compare_gw_metrics(path, pairs, label):
    rows = read_rows(path, ["model", "period", "samples", "mae_m", "rmse_m", "r2"])
    seen = set()
    for r in rows:
        k = r["period"], r["model"]
        require(k in pairs and k not in seen, f"{label}: unexpected or duplicate metric {k}")
        seen.add(k)
        m = metrics(pairs[k])
        for original, calculated in (("samples", "samples"), ("mae_m", "mae"), ("rmse_m", "rmse"), ("r2", "r2")):
            close(m[calculated], finite(r[original], original), f"{label} {k} {original}")
    require(seen == set(pairs), f"{label}: missing model metrics")
    for split in SPLITS:
        available = [(metrics(v)["mae"], k[1]) for k, v in pairs.items() if k[0] == split]
        print(f"  {split}: {len(next(v for k,v in pairs.items() if k[0]==split))} paired samples per model")
        for mae, model in sorted(available):
            print(f"    {model:<24} MAE {mae:.6f} m")


def audit_gw(root):
    f = root / "data/processed/forecasting"
    ab = f / "climate_experiments"
    pairs, cohort = check_gw(ab / "model_predictions.csv", {m:m for m in CLIMATE_MODELS}, 32, "Climate ablation")
    print("PASS 1: 32-district climate experiment has one complete calendar and common targets")
    compare_gw_metrics(ab / "model_comparison.csv", pairs, "Climate ablation")
    print("PASS 2: All 12 pooled climate metrics reconcile with prediction pairs")
    cols = dict(seasonal_naive="seasonal_prediction_m", persistence="persistence_prediction_m",
                xgboost_historical="historical_prediction_m", xgboost_enso="enso_prediction_m")
    standalone, expanded = check_gw(f / "enso_predictions.csv", cols, 33, "Standalone ENSO")
    require(cohort.issubset(expanded), "Climate cohort is not a subset of standalone ENSO cohort")
    compare_gw_metrics(f / "enso_model_comparison.csv", standalone, "Standalone ENSO")
    print("PASS 3: Separate 33-district ENSO comparison reconciles")
    print("  District absent from climate experiment:", ", ".join(sorted(expanded-cohort)))
    models_dir = root / "models/groundwater/climate_experiments"
    for m in CLIMATE_MODELS[2:]:
        meta = json.loads((models_dir / f"{m}_metadata.json").read_text(encoding="utf-8"))
        require(meta["model"] == m and meta["target"] == "groundwater_depth_m" and
                meta["forecast_horizon_months"] == 1 and
                set(meta["districts"]) == cohort and
                meta["validation_samples"] == 384 and
                date.fromisoformat(meta["training_end"]).year <= 2022,
                f"Metadata inconsistent: {m}")
        require(isinstance(meta["features"], list) and len(meta["features"]) == len(set(meta["features"])),
                f"Invalid feature list: {m}")
        oni = {"oni_lag_3m", "oni_lag_6m", "oni_lag_12m"}
        require((oni.issubset(meta["features"]) if m.endswith("enso") else not oni.intersection(meta["features"])),
                f"Unexpected ONI inputs: {m}")
        artifact = models_dir / f"{m}.joblib"
        require(artifact.stat().st_size > 0, f"Empty model: {m}")
        print(f"  {m}: {len(meta['features'])} features; SHA256 {hash_file(artifact)}")
    print("PASS 4: Climate model metadata and artifact presence verified (not deserialized)")
    return cohort


def audit_enso(root):
    raw = root / "data/raw/enso/oni.data"
    lines = [s.strip() for s in raw.read_text(encoding="utf-8").splitlines() if s.strip()]
    start, end = map(int, lines[0].split())
    n = end-start+1
    require(start <= 1990 and end >= 2025, "NOAA snapshot does not cover the expected lag history")
    require(len(lines) >= n+2, "Truncated NOAA file")
    missing = finite(lines[n+1].split()[0], "missing marker")
    vals = {}
    for y, line in zip(range(start, end+1), lines[1:n+1]):
        parts = line.split()
        require(len(parts) == 13 and int(parts[0]) == y, f"Invalid NOAA row for {y}")
        for m, item in enumerate(parts[1:], 1):
            v = finite(item, "raw ONI")
            vals[y*12+m-1] = None if v == missing else v
    processed = root / "data/processed/enso_monthly.csv"
    required = ["date", "year", "month", "season", "oni_c", "oni_condition", "oni_lag_3m", "oni_lag_6m", "oni_lag_12m"]
    rows = read_rows(processed, required)
    seen = set()
    counts = defaultdict(int)
    for r in rows:
        d = date.fromisoformat(r["date"])
        require(d.day == 1 and 1991 <= d.year <= 2025 and d not in seen, f"Invalid ONI calendar: {d}")
        require(int(r["year"]) == d.year and int(r["month"]) == d.month and r["season"] == SEASONS[d.month-1],
                f"ONI label mismatch: {d}")
        seen.add(d)
        idx = d.year*12+d.month-1
        for offset, col in ((0,"oni_c"), (3,"oni_lag_3m"), (6,"oni_lag_6m"), (12,"oni_lag_12m")):
            expected = vals[idx-offset]
            actual = r[col].strip()
            if expected is None:
                require(actual == "" or actual.lower() in ("nan","na"), f"Expected missing {col}: {d}")
            else:
                close(finite(actual, col), expected, f"{d} {col}")
        v = vals[idx]
        condition = "Missing" if v is None else "Warm" if v >= .5 else "Cool" if v <= -.5 else "Neutral"
        require(r["oni_condition"] == condition, f"ONI condition mismatch: {d}")
        counts[condition] += 1
    require(seen == {date(y,m,1) for y in range(1991,2026) for m in range(1,13)}, "Incomplete processed ONI calendar")
    print("PASS 5: 420 ONI months, raw snapshot values and lag alignment reconcile")
    print("  Conditions (not official episode classifications):", dict(sorted(counts.items())))
    print("  Raw ONI SHA256:", hash_file(raw))
    print("  Processed ONI SHA256:", hash_file(processed))


def audit_demand(root):
    f = root / "data/processed/forecasting/water_demand"
    rows = read_rows(f/"predictions.csv", ["date","zone_id","required_volume_m3","prediction_m3","model","split"])
    pairs, keys, actuals = defaultdict(list), defaultdict(set), {}
    for r in rows:
        k = r["split"], r["model"]
        require(k[0] in SPLITS and k[1] in DEMAND_MODELS and r["zone_id"] in "ABCDE" and len(r["zone_id"]) == 1,
                f"Invalid demand row identifiers: {k}")
        d = date.fromisoformat(r["date"])
        row_key = r["zone_id"], d
        require(row_key not in keys[k], f"Duplicate demand key: {k} {row_key}")
        keys[k].add(row_key)
        actual = finite(r["required_volume_m3"], "demand reference")
        predicted = finite(r["prediction_m3"], "demand prediction")
        require(actual > 0 and predicted >= 0, "Invalid demand volume")
        if row_key in actuals:
            close(actual, actuals[row_key], f"Different reference demand: {row_key}")
        actuals[row_key] = actual
        pairs[k].append((actual,predicted))
    expected_keys = {(s,m) for s in SPLITS for m in DEMAND_MODELS}
    require(set(pairs) == expected_keys, "Missing demand model/period")
    for s,m in expected_keys:
        require(keys[(s,m)] == {(z,d) for z in "ABCDE" for d in all_dates(s,False)}, f"Incomplete demand cohort {s}/{m}")
    seen = set()
    for r in read_rows(f/"model_comparison.csv", ["split","model","mae_m3","rmse_m3","r2","wape_pct"]):
        k = r["split"], r["model"]
        require(k in pairs and k not in seen, f"Invalid demand metric {k}")
        seen.add(k)
        calculated = metrics(pairs[k])
        wape = 100 * math.fsum(abs(a-p) for a,p in pairs[k]) / math.fsum(a for a,_ in pairs[k])
        for col, v in (("mae_m3",calculated["mae"]),("rmse_m3",calculated["rmse"]),("r2",calculated["r2"]),("wape_pct",wape)):
            close(v, finite(r[col],col), f"Demand {k} {col}")
    require(seen == expected_keys, "Incomplete demand comparison")
    print("PASS 6: All five synthetic zones, validation/test calendars and eight demand metric rows reconcile")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    try:
        audit_gw(args.root)
        audit_enso(args.root)
        audit_demand(args.root)
    except (OSError, ValueError, KeyError, TypeError, IndexError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        return 1
    print("SUCCESS: Saved forecasting evidence is internally consistent.")
    print("LIMITATION: Retrospective results only; no proof of real-time, causal, or operational validity.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
