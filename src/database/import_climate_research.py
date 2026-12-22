"""Validate and import the frozen ENSO and climate experiments (no retraining).

Run from repository root:
    python -m src.database.import_climate_research --check-only
    python -m src.database.import_climate_research
Requires the previous audit_climate_experiments.py and the new Node importer.
"""
import argparse
import hashlib
import json
import subprocess
import sys
from collections import Counter
from pathlib import Path

from src.forecasting import audit_climate_experiments as audit

ROOT = Path(__file__).resolve().parents[2]
SNAPSHOT = "climate_research_v1"
ABLATION = "climate_ablation_32"
ENSO = "enso_comparison_33"
EXP = {
    ABLATION: ("climate_experiments/model_predictions.csv",
               "climate_experiments/model_comparison.csv",
               {m: m for m in audit.CLIMATE_MODELS}, 32),
    ENSO: ("enso_predictions.csv", "enso_model_comparison.csv",
           dict(seasonal_naive="seasonal_prediction_m",
                persistence="persistence_prediction_m",
                xgboost_historical="historical_prediction_m",
                xgboost_enso="enso_prediction_m"), 33),
}
COUNTS = dict(climate_research_snapshots=1, climate_research_enso=420,
              climate_research_experiments=2, climate_research_models=10,
              climate_research_samples=2340, climate_research_predictions=11664,
              climate_research_feature_importance=202)


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fingerprint(manifest):
    text = "".join(f"{p}\t{manifest[p]}\n" for p in sorted(manifest))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def prepare(root):
    base = root / "data/processed/forecasting"
    processed = root / "data/processed/enso_monthly.csv"
    importance_path = base / "climate_experiments/feature_importance.csv"
    model_dir = root / "models/groundwater"
    artifact_paths = {}
    for exp_id, (_, _, columns, _) in EXP.items():
        for model in columns:
            if not model.startswith("xgboost_"):
                continue
            if exp_id == ABLATION:
                folder = model_dir / "climate_experiments"
                metadata = folder / f"{model}_metadata.json"
            else:
                folder = model_dir
                metadata = folder / ("xgboost_metadata.json" if model == "xgboost_historical"
                                     else "xgboost_enso_metadata.json")
            artifact_paths[(exp_id, model)] = (folder / f"{model}.joblib", metadata)
    paths = [root / "data/raw/enso/oni.data", processed, importance_path]
    for pred, metrics, _, _ in EXP.values():
        paths.extend((base / pred, base / metrics))
    for model, metadata in artifact_paths.values():
        paths.extend((model, metadata))
    # Capture the precise input snapshot before validation.
    manifest = {p.relative_to(root).as_posix(): audit.hash_file(p) for p in sorted(paths)}
    audit.audit_gw(root)
    audit.audit_enso(root)

    tables = {name: [] for name in COUNTS}
    tables["climate_research_snapshots"].append([SNAPSHOT, fingerprint(manifest), manifest])
    for r in audit.read_rows(processed, ["date","season","oni_c","oni_condition","oni_lag_3m","oni_lag_6m","oni_lag_12m"]):
        def maybe(col):
            value = r[col].strip()
            return None if value.lower() in ("","na","nan") else audit.finite(value, col)
        tables["climate_research_enso"].append(
            [SNAPSHOT, r["date"], r["season"], maybe("oni_c"), r["oni_condition"],
             maybe("oni_lag_3m"), maybe("oni_lag_6m"), maybe("oni_lag_12m")])

    pooled = []
    expected_importance = {}
    for exp_id, (pred_file, metric_file, columns, districts) in EXP.items():
        tables["climate_research_experiments"].append([SNAPSHOT, exp_id, districts, len(columns)])
        for model in columns:
            features, sha = None, None
            family = "XGBoost" if model.startswith("xgboost_") else "statistical_baseline"
            if family == "XGBoost":
                artifact, meta_path = artifact_paths[(exp_id, model)]
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
                features = meta["features"]
                require(meta["target"] == "groundwater_depth_m" and meta["forecast_horizon_months"] == 1,
                        f"Unexpected target or horizon: {meta_path.name}")
                require(isinstance(features, list) and len(features) == len(set(features))
                        and all(isinstance(x,str) and x for x in features) and "district_name" in features,
                        f"Invalid features: {meta_path.name}")
                sha = manifest[artifact.relative_to(root).as_posix()]
                if exp_id == ABLATION:
                    expected_importance[model] = len(features)-1+districts
            tables["climate_research_models"].append([SNAPSHOT, exp_id, model, family, features, sha])
        for r in audit.read_rows(base / pred_file, ["district_name","month","period","groundwater_depth_m",*columns.values()]):
            key = [SNAPSHOT, exp_id, r["district_name"], r["month"]]
            tables["climate_research_samples"].append(
                key + [r["period"], audit.finite(r["groundwater_depth_m"], "actual")])
            for model, col in columns.items():
                tables["climate_research_predictions"].append(key + [model,audit.finite(r[col], col)])
        for r in audit.read_rows(base / metric_file, ["period","model","samples","mae_m","rmse_m","r2"]):
            pooled.append([exp_id,r["model"],r["period"],int(r["samples"]),
                           *[audit.finite(r[c],c) for c in ("mae_m","rmse_m","r2")]])

    counts, seen = Counter(), set()
    for r in audit.read_rows(importance_path, ["model","feature","importance"]):
        model, feature = r["model"], r["feature"]
        require(model in expected_importance and 1 <= len(feature) <= 200
                and (model,feature) not in seen, f"Invalid feature importance: {model}/{feature}")
        seen.add((model,feature))
        value = audit.finite(r["importance"], "importance")
        require(0 <= value <= 1, "Feature importance outside [0,1]")
        counts[model]+=1
        tables["climate_research_feature_importance"].append([SNAPSHOT,ABLATION,model,feature,value])
    require(dict(counts) == expected_importance, f"Feature counts differ: {dict(counts)} != {expected_importance}")
    for name, rows in tables.items():
        require(len(rows) == COUNTS[name], f"Unexpected row count for {name}: {len(rows)}")
        print(f"  {name}: {len(rows)}")
    require(len(pooled) == 20, "Unexpected pooled metrics count")
    for path in paths:
        require(audit.hash_file(path) == manifest[path.relative_to(root).as_posix()],
                f"Input file changed during preparation: {path.name}")
    print("Frozen source-manifest SHA256:", fingerprint(manifest))
    return {"snapshot_id": SNAPSHOT, "tables": tables, "expected_pooled": pooled}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check-only", action="store_true")
    args = parser.parse_args()
    payload = prepare(ROOT)
    if args.check_only:
        print("PASS: climate import payload verified; database not contacted.")
        return
    backend = ROOT / "backend"
    script = backend / "src/database/import_climate_research.js"
    require(script.is_file(), f"Missing Node importer: {script}")
    subprocess.run(["node", str(script)], cwd=backend, input=json.dumps(payload, allow_nan=False),
                   text=True, encoding="utf-8", check=True)
    print("SUCCESS: climate research import completed.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, IndexError, subprocess.CalledProcessError) as exc:
        print(f"FAIL: {exc}", file=sys.stderr)
        sys.exit(1)