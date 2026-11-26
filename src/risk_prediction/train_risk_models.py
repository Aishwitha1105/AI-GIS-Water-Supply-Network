
import os

# Limit computational resource consumption.
os.environ["OMP_NUM_THREADS"] = "2"
os.environ["OPENBLAS_NUM_THREADS"] = "2"
os.environ["MKL_NUM_THREADS"] = "2"
os.environ["NUMEXPR_NUM_THREADS"] = "2"

from pathlib import Path
import gc
import json
import time

import joblib
import numpy as np
import pandas as pd

from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import (
    OneHotEncoder,
    StandardScaler,
)
from sklearn.impute import SimpleImputer
from sklearn.pipeline import Pipeline
from sklearn.linear_model import LogisticRegression
from sklearn.ensemble import RandomForestClassifier

from sklearn.metrics import (
    average_precision_score,
    roc_auc_score,
    precision_recall_curve,
    precision_score,
    recall_score,
    f1_score,
    confusion_matrix,
)

from xgboost import XGBClassifier

from inspect_pipeline_data import file_hash


ROOT_DIR = Path(__file__).resolve().parents[2]

FEATURE_DIR = (
    ROOT_DIR
    / "data/processed/pipeline_risk/model_features"
)

DATASET_FILE = (
    FEATURE_DIR / "pipeline_pipe_years.csv.gz"
)

METADATA_FILE = (
    FEATURE_DIR / "feature_dataset_metadata.json"
)

OUTPUT_DIR = (
    ROOT_DIR
    / "data/processed/pipeline_risk/model_experiments"
)

MODEL_DIR = (
    ROOT_DIR / "models/pipeline_risk"
)

RANDOM_SEED = 42
N_JOBS = 2

TARGET = "associated_break_label"

ATTRIBUTE_FEATURES = [
    "pipe_age_years",
    "diameter_mm",
    "length_m",
    "material",
]

HISTORY_FEATURES = [
    "prior_break_count",
    "breaks_previous_3_years",
    "breaks_previous_5_years",
    "years_since_last_break",
    "has_prior_break",
]

ALL_FEATURES = (
    ATTRIBUTE_FEATURES + HISTORY_FEATURES
)

EXPECTED_COUNTS = {
    "training": (528400, 1845),
    "validation": (173093, 462),
    "testing": (179712, 446),
}


def print_section(title):
    print("\n" + "=" * 70)
    print(title)
    print("=" * 70)


def load_dataset():
    with METADATA_FILE.open(
        encoding="utf-8"
    ) as file:
        metadata = json.load(file)

    columns = [
        "asset_id",
        "year",
        "split",
        *ALL_FEATURES,
        TARGET,
        "include_primary_experiment",
        "uncertain_association",
    ]

    dtypes = {
        "asset_id": "category",
        "year": "int16",
        "split": "category",
        "material": "category",
        "pipe_age_years": "int16",
        "diameter_mm": "float32",
        "length_m": "float32",
        "prior_break_count": "int16",
        "breaks_previous_3_years": "int16",
        "breaks_previous_5_years": "int16",
        "years_since_last_break": "float32",
        "has_prior_break": "int8",
        TARGET: "int8",
        "include_primary_experiment": "bool",
        "uncertain_association": "bool",
    }

    data = pd.read_csv(
        DATASET_FILE,
        usecols=columns,
        dtype=dtypes,
        compression="gzip",
    )

    if len(data) != metadata["total_pipe_years"]:
        raise RuntimeError(
            "Dataset row count mismatch."
        )

    if int(data[TARGET].sum()) != metadata[
        "positive_pipe_years"
    ]:
        raise RuntimeError(
            "Positive association count mismatch."
        )

    if data.duplicated(
        subset=["asset_id", "year"]
    ).any():
        raise RuntimeError(
            "Duplicate pipe-year observations."
        )

    if not data[TARGET].isin([0, 1]).all():
        raise ValueError(
            "Unexpected target values."
        )

    data = data[
        data["include_primary_experiment"]
    ].copy()

    splits = {}

    expected_years = {
        "training": (2010, 2019),
        "validation": (2020, 2022),
        "testing": (2023, 2025),
    }

    for name, (count, positives) in (
        EXPECTED_COUNTS.items()
    ):
        group = data[
            data["split"] == name
        ].copy()

        if (
            len(group) != count
            or int(group[TARGET].sum()) != positives
        ):
            raise RuntimeError(
                f"Split count mismatch: {name}"
            )

        first, last = expected_years[name]

        if not group["year"].between(
            first, last
        ).all():
            raise RuntimeError(
                f"Temporal split error: {name}"
            )

        splits[name] = group

        print(
            f"{name}: {len(group):,} observations, "
            f"{positives:,} positives"
        )

    del data
    gc.collect()

    return splits, metadata


def make_preprocessor(features, scale=False):
    numeric = [
        column for column in features
        if column != "material"
    ]

    numeric_steps = [
        (
            "imputer",
            SimpleImputer(
                strategy="constant",
                fill_value=-1,
            ),
        ),
    ]

    if scale:
        numeric_steps.append(
            ("scaler", StandardScaler())
        )

    return ColumnTransformer(
        transformers=[
            (
                "numeric",
                Pipeline(numeric_steps),
                numeric,
            ),
            (
                "material",
                OneHotEncoder(
                    handle_unknown="ignore",
                    sparse_output=True,
                    dtype=np.float32,
                ),
                ["material"],
            ),
        ],
        sparse_threshold=1.0,
    )


def make_models(class_ratio):
    return [
        {
            "model_id": "M1_logistic_regression",
            "features": ALL_FEATURES,
            "scale": True,
            "estimator": LogisticRegression(
                class_weight="balanced",
                solver="lbfgs",
                max_iter=1000,
                random_state=RANDOM_SEED,
            ),
        },
        {
            "model_id": "M2_random_forest",
            "features": ALL_FEATURES,
            "scale": False,
            "estimator": RandomForestClassifier(
                n_estimators=100,
                max_depth=12,
                min_samples_leaf=20,
                max_features="sqrt",
                class_weight="balanced_subsample",
                n_jobs=N_JOBS,
                random_state=RANDOM_SEED,
            ),
        },
        {
            "model_id": "M3_xgboost",
            "features": ALL_FEATURES,
            "scale": False,
            "estimator": XGBClassifier(
                n_estimators=200,
                max_depth=4,
                learning_rate=0.05,
                subsample=0.8,
                colsample_bytree=0.8,
                reg_lambda=1.0,
                scale_pos_weight=class_ratio,
                tree_method="hist",
                eval_metric="logloss",
                n_jobs=N_JOBS,
                random_state=RANDOM_SEED,
            ),
        },
        {
            "model_id": "M4_xgboost_attributes_only",
            "features": ATTRIBUTE_FEATURES,
            "scale": False,
            "estimator": XGBClassifier(
                n_estimators=200,
                max_depth=4,
                learning_rate=0.05,
                subsample=0.8,
                colsample_bytree=0.8,
                reg_lambda=1.0,
                scale_pos_weight=class_ratio,
                tree_method="hist",
                eval_metric="logloss",
                n_jobs=N_JOBS,
                random_state=RANDOM_SEED,
            ),
        },
    ]


def select_threshold(y_true, scores):
    precision, recall, thresholds = (
        precision_recall_curve(
            y_true,
            scores,
        )
    )

    if len(thresholds) == 0:
        raise RuntimeError(
            "No classification thresholds."
        )

    precision = precision[:-1]
    recall = recall[:-1]

    denominator = precision + recall

    f1 = np.divide(
        2 * precision * recall,
        denominator,
        out=np.zeros_like(denominator),
        where=denominator > 0,
    )

    index = int(np.argmax(f1))

    return float(thresholds[index])


def annual_top_k_metrics(group, scores, fraction):
    # Select a fixed inspection fraction separately
    # within each year, rather than mixing years.
    # Asset ID is used only as a deterministic
    # tie-breaker, never as a predictive feature.

    ranking = pd.DataFrame({
        "year": group["year"].to_numpy(),
        "asset_id": (
            group["asset_id"]
            .astype(str)
            .to_numpy()
        ),
        "target": group[TARGET].to_numpy(),
        "score": scores,
    })

    selected_count = 0
    captured_count = 0
    boundary_tie_years = 0

    total_positives = int(
        ranking["target"].sum()
    )

    for _, annual in ranking.groupby("year"):
        annual = annual.sort_values(
            ["score", "asset_id"],
            ascending=[False, True],
        )

        k = max(
            1,
            int(np.ceil(len(annual) * fraction)),
        )

        selected = annual.iloc[:k]

        selected_count += len(selected)

        captured_count += int(
            selected["target"].sum()
        )

        if k < len(annual):
            if (
                annual.iloc[k - 1]["score"]
                == annual.iloc[k]["score"]
            ):
                boundary_tie_years += 1

    return {
        "selected": selected_count,
        "captured": captured_count,
        "recall": (
            captured_count / total_positives
            if total_positives else 0.0
        ),
        "precision": (
            captured_count / selected_count
            if selected_count else 0.0
        ),
        "boundary_tie_years": boundary_tie_years,
    }


def evaluate_scores(
    model_id,
    split_name,
    group,
    scores,
    threshold,
):
    y_true = group[TARGET].to_numpy()

    scores = np.asarray(
        scores, dtype=np.float64
    )

    if len(scores) != len(y_true):
        raise RuntimeError(
            "Prediction count mismatch."
        )

    if not np.isfinite(scores).all():
        raise RuntimeError(
            "Nonfinite prediction scores."
        )

    predicted = (
        scores >= threshold
    ).astype(np.int8)

    tn, fp, fn, tp = confusion_matrix(
        y_true,
        predicted,
        labels=[0, 1],
    ).ravel()

    prevalence = float(y_true.mean())

    ap = float(
        average_precision_score(
            y_true, scores
        )
    )

    result = {
        "model_id": model_id,
        "split": split_name,
        "observations": len(group),
        "positive_associations": int(
            y_true.sum()
        ),
        "positive_prevalence": prevalence,
        "average_precision": ap,
        "ap_lift_over_prevalence": (
            ap / prevalence
        ),
        "roc_auc": float(
            roc_auc_score(
                y_true, scores
            )
        ),
        "validation_selected_threshold": (
            threshold
        ),
        "precision": float(
            precision_score(
                y_true,
                predicted,
                zero_division=0,
            )
        ),
        "recall": float(
            recall_score(
                y_true,
                predicted,
                zero_division=0,
            )
        ),
        "f1": float(
            f1_score(
                y_true,
                predicted,
                zero_division=0,
            )
        ),
        "true_positive": int(tp),
        "false_positive_proxy": int(fp),
        "false_negative": int(fn),
        "true_negative_proxy": int(tn),
    }

    for percentage in [1, 5, 10]:
        top = annual_top_k_metrics(
            group,
            scores,
            percentage / 100,
        )

        for key, value in top.items():
            result[
                f"top_{percentage}pct_{key}"
            ] = value

    return result


def save_predictions(
    model_id,
    split_name,
    group,
    scores,
    threshold,
):
    output = pd.DataFrame({
        "asset_id": (
            group["asset_id"]
            .astype(str)
            .to_numpy()
        ),
        "year": group["year"].to_numpy(),
        "associated_break_label": (
            group[TARGET].to_numpy()
        ),
        "uncertain_association": (
            group["uncertain_association"]
            .to_numpy()
        ),
        "susceptibility_score": scores,
        "predicted_association": (
            scores >= threshold
        ).astype(np.int8),
    })

    output.to_csv(
        OUTPUT_DIR
        / f"{model_id}_{split_name}_predictions.csv.gz",
        index=False,
        compression="gzip",
    )


def train_models(splits, dataset_hash):
    train = splits["training"]
    validation = splits["validation"]

    y_train = train[TARGET].to_numpy()
    y_validation = validation[TARGET].to_numpy()

    class_ratio = float(
        (y_train == 0).sum()
        / (y_train == 1).sum()
    )

    print(
        "Training unlabeled-to-positive ratio:",
        class_ratio,
    )

    validation_results = []
    training_records = []

    # Baseline uses only the historical count.
    baseline_id = "M0_prior_break_count"

    baseline_scores = (
        validation["prior_break_count"]
        .to_numpy(dtype=float)
    )

    threshold = select_threshold(
        y_validation,
        baseline_scores,
    )

    result = evaluate_scores(
        baseline_id,
        "validation",
        validation,
        baseline_scores,
        threshold,
    )

    validation_results.append(result)

    training_records.append({
        "model_id": baseline_id,
        "features": ["prior_break_count"],
        "threshold": threshold,
        "training_seconds": 0.0,
        "model_file": None,
    })

    save_predictions(
        baseline_id,
        "validation",
        validation,
        baseline_scores,
        threshold,
    )

    for config in make_models(class_ratio):
        model_id = config["model_id"]
        features = config["features"]

        print_section(
            f"TRAINING {model_id}"
        )

        start = time.perf_counter()

        model = Pipeline([
            (
                "preprocessor",
                make_preprocessor(
                    features,
                    scale=config["scale"],
                ),
            ),
            (
                "classifier",
                config["estimator"],
            ),
        ])

        model.fit(
            train[features],
            y_train,
        )

        scores = model.predict_proba(
            validation[features]
        )[:, 1]

        threshold = select_threshold(
            y_validation,
            scores,
        )

        result = evaluate_scores(
            model_id,
            "validation",
            validation,
            scores,
            threshold,
        )

        model_file = (
            MODEL_DIR / f"{model_id}.joblib"
        )

        joblib.dump(
            {
                "model": model,
                "features": features,
                "threshold": threshold,
                "dataset_sha256": dataset_hash,
                "score_interpretation": (
                    "Relative association "
                    "susceptibility"
                ),
                "confirmed_failure_probability": False,
            },
            model_file,
            compress=3,
        )

        elapsed = float(
            time.perf_counter() - start
        )

        validation_results.append(result)

        training_records.append({
            "model_id": model_id,
            "features": features,
            "threshold": threshold,
            "training_seconds": elapsed,
            "model_file": str(
                model_file.relative_to(ROOT_DIR)
            ),
        })

        save_predictions(
            model_id,
            "validation",
            validation,
            scores,
            threshold,
        )

        print(
            "Validation AP:",
            result["average_precision"],
        )

        print(
            "Validation ROC-AUC:",
            result["roc_auc"],
        )

        print(
            "Validation F1:",
            result["f1"],
        )

        print(
            "Validation top 5% recall:",
            result["top_5pct_recall"],
        )

        print(
            f"Elapsed: {elapsed:.2f} seconds"
        )

        del model, scores
        gc.collect()

    return (
        pd.DataFrame(validation_results),
        training_records,
    )


def main():
    start = time.perf_counter()

    OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    MODEL_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print_section(
        "PIPELINE SUSCEPTIBILITY MODEL EXPERIMENT"
    )

    dataset_hash = file_hash(DATASET_FILE)

    splits, metadata = load_dataset()

    validation_results, training_records = (
        train_models(
            splits,
            dataset_hash,
        )
    )

    validation_results = (
        validation_results.sort_values(
            "average_precision",
            ascending=False,
            kind="stable",
        ).reset_index(drop=True)
    )

    selected_model = str(
        validation_results.iloc[0]["model_id"]
    )

    if file_hash(DATASET_FILE) != dataset_hash:
        raise RuntimeError(
            "Feature dataset integrity check failed."
        )

    validation_results.to_csv(
        OUTPUT_DIR / "validation_model_comparison.csv",
        index=False,
    )

    summary = {
        "data_provider": "The City of Calgary",
        "is_synthetic": False,
        "prediction_objective": metadata[
            "prediction_objective"
        ],
        "dataset_sha256": dataset_hash,
        "dataset_unchanged": True,
        "model_selection_metric": (
            "validation_average_precision"
        ),
        "selected_model": selected_model,
        "training_records": training_records,
        "validation_results": (
            validation_results.to_dict(
                orient="records"
            )
        ),
        "test_evaluation_performed": False,
        "historical_exposure_verified": False,
        "survivorship_bias_resolved": False,
        "confirmed_failure_probability": False,
        "synthetic_failure_labels_used": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    with (
        OUTPUT_DIR / "training_summary.json"
    ).open("w", encoding="utf-8") as file:
        json.dump(
            summary,
            file,
            indent=2,
            allow_nan=False,
        )

    print_section(
        "VALIDATION MODEL COMPARISON"
    )

    display_columns = [
        "model_id",
        "average_precision",
        "ap_lift_over_prevalence",
        "roc_auc",
        "precision",
        "recall",
        "f1",
        "top_1pct_recall",
        "top_5pct_recall",
        "top_10pct_recall",
    ]

    print(
        validation_results[
            display_columns
        ].to_string(index=False)
    )

    print_section("TRAINING SUMMARY")

    print(
        json.dumps(
            summary,
            indent=2,
            allow_nan=False,
        )
    )

    print("\nSelected model:", selected_model)
    print("Reports saved to:", OUTPUT_DIR)
    print("Models saved to:", MODEL_DIR)
    print("Feature dataset unchanged.")
    print("Test set evaluation deferred.")
    print("No confirmed failure probabilities produced.")


if __name__ == "__main__":
    main()
