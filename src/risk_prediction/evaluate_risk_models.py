
from pathlib import Path
import json
import time
import gc

from train_risk_models import (
    ROOT_DIR,
    DATASET_FILE,
    OUTPUT_DIR,
    TARGET,
    ALL_FEATURES,
    EXPECTED_COUNTS,
    evaluate_scores,
    print_section,
)

import joblib
import numpy as np
import pandas as pd

from inspect_pipeline_data import file_hash


TRAINING_SUMMARY_FILE = (
    OUTPUT_DIR / "training_summary.json"
)

TEST_OUTPUT_DIR = (
    ROOT_DIR
    / "data/processed/pipeline_risk"
    / "test_evaluation"
)

EXPECTED_SELECTED_MODEL = "M2_random_forest"

TEST_START_YEAR = 2023
TEST_END_YEAR = 2025

EXPECTED_UNSCREENED_ROWS = 179913
EXPECTED_SCREENED_ROWS = 179712
EXPECTED_POSITIVES = 446


def load_test_data():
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
        "asset_id": "str",
        "year": "int16",
        "split": "category",
        "material": "str",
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

    frames = []

    # Read in batches to reduce memory use.
    for chunk in pd.read_csv(
        DATASET_FILE,
        usecols=columns,
        dtype=dtypes,
        compression="gzip",
        chunksize=100000,
    ):
        selected = chunk[
            chunk["split"].eq("testing")
        ].copy()

        if not selected.empty:
            frames.append(selected)

    test = pd.concat(
        frames,
        ignore_index=True,
    )

    del frames
    gc.collect()

    if not test["year"].between(
        TEST_START_YEAR,
        TEST_END_YEAR,
    ).all():
        raise RuntimeError(
            "Unexpected test years."
        )

    if test.duplicated(
        subset=["asset_id", "year"]
    ).any():
        raise RuntimeError(
            "Duplicate test pipe-years."
        )

    if not test[TARGET].isin([0, 1]).all():
        raise RuntimeError(
            "Invalid target values."
        )

    screened = test[
        test["include_primary_experiment"]
    ]

    if len(test) != EXPECTED_UNSCREENED_ROWS:
        raise RuntimeError(
            "Unscreened test count mismatch."
        )

    if len(screened) != EXPECTED_SCREENED_ROWS:
        raise RuntimeError(
            "Screened test count mismatch."
        )

    if (
        int(test[TARGET].sum())
        != EXPECTED_POSITIVES
        or int(screened[TARGET].sum())
        != EXPECTED_POSITIVES
    ):
        raise RuntimeError(
            "Test positive count mismatch."
        )

    if (
        len(screened),
        int(screened[TARGET].sum()),
    ) != EXPECTED_COUNTS["testing"]:
        raise RuntimeError(
            "Training configuration mismatch."
        )

    return test


def predict_frozen_model(
    record,
    test,
    dataset_hash,
):
    model_id = record["model_id"]

    threshold = float(record["threshold"])

    features = record["features"]

    if model_id == "M0_prior_break_count":
        scores = test[
            "prior_break_count"
        ].to_numpy(dtype=float)

        return scores, threshold

    model_path = (
        ROOT_DIR / record["model_file"]
    )

    bundle = joblib.load(model_path)

    if bundle["dataset_sha256"] != dataset_hash:
        raise RuntimeError(
            f"Dataset hash mismatch: {model_id}"
        )

    if bundle["features"] != features:
        raise RuntimeError(
            f"Feature mismatch: {model_id}"
        )

    if float(bundle["threshold"]) != threshold:
        raise RuntimeError(
            f"Threshold mismatch: {model_id}"
        )

    if bundle[
        "confirmed_failure_probability"
    ] is not False:
        raise RuntimeError(
            "Unexpected score interpretation."
        )

    model = bundle["model"]

    scores = model.predict_proba(
        test[features]
    )[:, 1]

    scores = np.asarray(
        scores,
        dtype=np.float64,
    )

    if not np.isfinite(scores).all():
        raise RuntimeError(
            f"Invalid scores: {model_id}"
        )

    del model, bundle
    gc.collect()

    return scores, threshold


def save_test_predictions(
    model_id,
    test,
    scores,
    threshold,
):
    predictions = test[[
        "asset_id",
        "year",
        TARGET,
        "include_primary_experiment",
        "uncertain_association",
    ]].copy()

    predictions[
        "susceptibility_score"
    ] = scores

    predictions[
        "predicted_association"
    ] = (
        scores >= threshold
    ).astype("int8")

    predictions.to_csv(
        TEST_OUTPUT_DIR
        / f"{model_id}_test_predictions.csv.gz",
        index=False,
        compression="gzip",
    )


def compare_validation_test(
    validation_results,
    test_results,
):
    validation = pd.DataFrame(
        validation_results
    )

    screened = test_results[
        test_results["split"].eq(
            "testing_screened"
        )
    ]

    columns = [
        "model_id",
        "average_precision",
        "roc_auc",
        "f1",
        "top_1pct_recall",
        "top_5pct_recall",
        "top_10pct_recall",
    ]

    comparison = validation[columns].merge(
        screened[columns],
        on="model_id",
        suffixes=("_validation", "_test"),
        validate="one_to_one",
    )

    comparison["ap_change_pct"] = (
        100
        * (
            comparison[
                "average_precision_test"
            ]
            - comparison[
                "average_precision_validation"
            ]
        )
        / comparison[
            "average_precision_validation"
        ]
    )

    return comparison


def main():
    start = time.perf_counter()

    TEST_OUTPUT_DIR.mkdir(
        parents=True,
        exist_ok=True,
    )

    print_section(
        "FROZEN PIPELINE MODEL TEST EVALUATION"
    )

    with TRAINING_SUMMARY_FILE.open(
        encoding="utf-8"
    ) as file:
        training = json.load(file)

    dataset_hash = file_hash(DATASET_FILE)

    training_summary_hash = file_hash(
        TRAINING_SUMMARY_FILE
    )

    if dataset_hash != training[
        "dataset_sha256"
    ]:
        raise RuntimeError(
            "Feature dataset has changed."
        )

    if training["selected_model"] != (
        EXPECTED_SELECTED_MODEL
    ):
        raise RuntimeError(
            "Unexpected frozen model selection."
        )

    if training["model_selection_metric"] != (
        "validation_average_precision"
    ):
        raise RuntimeError(
            "Unexpected model selection metric."
        )

    records = training["training_records"]

    if len(records) != 5:
        raise RuntimeError(
            "Unexpected number of models."
        )

    model_hashes_before = {
        record["model_id"]: file_hash(
            ROOT_DIR / record["model_file"]
        )
        for record in records
        if record["model_file"] is not None
    }

    test = load_test_data()

    mask = test[
        "include_primary_experiment"
    ].to_numpy(dtype=bool)

    screened = test.loc[mask].copy()

    print("Frozen selected model:",
          EXPECTED_SELECTED_MODEL)

    print("Unscreened test rows:", len(test))
    print("Screened test rows:", len(screened))
    print("Positive associations:",
          int(test[TARGET].sum()))

    print("Excluded uncertain observations:",
          int((~mask).sum()))

    results = []
    annual_results = []

    for record in records:
        model_id = record["model_id"]

        print_section(
            f"EVALUATING {model_id}"
        )

        scores, threshold = (
            predict_frozen_model(
                record,
                test,
                dataset_hash,
            )
        )

        screened_result = evaluate_scores(
            model_id,
            "testing_screened",
            screened,
            scores[mask],
            threshold,
        )

        unscreened_result = evaluate_scores(
            model_id,
            "testing_unscreened",
            test,
            scores,
            threshold,
        )

        results.extend([
            screened_result,
            unscreened_result,
        ])

        for year in range(
            TEST_START_YEAR,
            TEST_END_YEAR + 1,
        ):
            annual_mask = (
                screened["year"]
                .to_numpy() == year
            )

            annual = screened.loc[
                annual_mask
            ]

            annual_result = evaluate_scores(
                model_id,
                f"testing_{year}",
                annual,
                scores[mask][annual_mask],
                threshold,
            )

            annual_result["year"] = year

            annual_results.append(
                annual_result
            )

        save_test_predictions(
            model_id,
            test,
            scores,
            threshold,
        )

        print("Frozen threshold:", threshold)

        print(
            "Screened test AP:",
            screened_result[
                "average_precision"
            ],
        )

        print(
            "Unscreened test AP:",
            unscreened_result[
                "average_precision"
            ],
        )

        print(
            "Screened test ROC-AUC:",
            screened_result["roc_auc"],
        )

        print(
            "Screened test top 5% recall:",
            screened_result[
                "top_5pct_recall"
            ],
        )

        del scores
        gc.collect()

    results_df = pd.DataFrame(results)

    annual_df = pd.DataFrame(
        annual_results
    )

    comparison = compare_validation_test(
        training["validation_results"],
        results_df,
    )

    screened_results = results_df[
        results_df["split"].eq(
            "testing_screened"
        )
    ].copy()

    unscreened_results = results_df[
        results_df["split"].eq(
            "testing_unscreened"
        )
    ].copy()

    sensitivity = screened_results[[
        "model_id",
        "average_precision",
        "roc_auc",
        "top_5pct_recall",
    ]].merge(
        unscreened_results[[
            "model_id",
            "average_precision",
            "roc_auc",
            "top_5pct_recall",
        ]],
        on="model_id",
        suffixes=(
            "_screened",
            "_unscreened",
        ),
        validate="one_to_one",
    )

    sensitivity["ap_difference"] = (
        sensitivity[
            "average_precision_screened"
        ]
        - sensitivity[
            "average_precision_unscreened"
        ]
    )

    model_hashes_after = {
        record["model_id"]: file_hash(
            ROOT_DIR / record["model_file"]
        )
        for record in records
        if record["model_file"] is not None
    }

    if model_hashes_before != model_hashes_after:
        raise RuntimeError(
            "Model files changed."
        )

    if file_hash(DATASET_FILE) != dataset_hash:
        raise RuntimeError(
            "Feature dataset changed."
        )

    if file_hash(TRAINING_SUMMARY_FILE) != (
        training_summary_hash
    ):
        raise RuntimeError(
            "Training summary changed."
        )

    results_df.to_csv(
        TEST_OUTPUT_DIR
        / "test_model_comparison.csv",
        index=False,
    )

    annual_df.to_csv(
        TEST_OUTPUT_DIR
        / "annual_test_metrics.csv",
        index=False,
    )

    comparison.to_csv(
        TEST_OUTPUT_DIR
        / "validation_test_comparison.csv",
        index=False,
    )

    sensitivity.to_csv(
        TEST_OUTPUT_DIR
        / "uncertainty_screening_sensitivity.csv",
        index=False,
    )

    summary = {
        "data_provider": "The City of Calgary",
        "is_synthetic": False,
        "prediction_objective": training[
            "prediction_objective"
        ],
        "frozen_selected_model": (
            EXPECTED_SELECTED_MODEL
        ),
        "model_selection_metric": (
            "validation_average_precision"
        ),
        "test_start_year": TEST_START_YEAR,
        "test_end_year": TEST_END_YEAR,
        "screened_test_observations": len(
            screened
        ),
        "unscreened_test_observations": len(
            test
        ),
        "test_positive_associations": int(
            test[TARGET].sum()
        ),
        "test_results": (
            results_df.to_dict(
                orient="records"
            )
        ),
        "annual_test_results": (
            annual_df.to_dict(
                orient="records"
            )
        ),
        "validation_test_comparison": (
            comparison.to_dict(
                orient="records"
            )
        ),
        "screening_sensitivity": (
            sensitivity.to_dict(
                orient="records"
            )
        ),
        "dataset_sha256": dataset_hash,
        "training_summary_sha256": (
            training_summary_hash
        ),
        "model_sha256": model_hashes_before,
        "dataset_unchanged": True,
        "model_files_unchanged": True,
        "training_summary_unchanged": True,
        "models_retrained": False,
        "thresholds_changed": False,
        "test_based_model_selection": False,
        "test_evaluation_performed": True,
        "historical_exposure_verified": False,
        "survivorship_bias_resolved": False,
        "confirmed_failure_probability": False,
        "synthetic_failure_labels_used": False,
        "runtime_seconds": float(
            time.perf_counter() - start
        ),
    }

    with (
        TEST_OUTPUT_DIR
        / "test_evaluation_summary.json"
    ).open("w", encoding="utf-8") as file:
        json.dump(
            summary,
            file,
            indent=2,
            allow_nan=False,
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

    print_section(
        "SCREENED TEST MODEL COMPARISON"
    )

    print(
        screened_results[
            display_columns
        ].to_string(index=False)
    )

    print_section(
        "UNSCREENED TEST MODEL COMPARISON"
    )

    print(
        unscreened_results[
            display_columns
        ].to_string(index=False)
    )

    print_section(
        "ANNUAL TEST PERFORMANCE"
    )

    print(
        annual_df[[
            "model_id",
            "year",
            "positive_associations",
            "average_precision",
            "roc_auc",
            "top_5pct_recall",
        ]].to_string(index=False)
    )

    print_section(
        "VALIDATION VS TEST COMPARISON"
    )

    print(
        comparison[[
            "model_id",
            "average_precision_validation",
            "average_precision_test",
            "ap_change_pct",
            "roc_auc_validation",
            "roc_auc_test",
        ]].to_string(index=False)
    )

    print_section(
        "UNCERTAINTY SCREENING SENSITIVITY"
    )

    print(
        sensitivity.to_string(index=False)
    )

    print("\nFrozen selected model:",
          EXPECTED_SELECTED_MODEL)

    print("Models retrained: False")
    print("Thresholds changed: False")
    print("Test-based model selection: False")
    print("Dataset unchanged: True")
    print("Model files unchanged: True")

    print(
        "Runtime:",
        round(summary["runtime_seconds"], 3),
        "seconds",
    )

    print(
        "Reports saved to:",
        TEST_OUTPUT_DIR,
    )

    print(
        "No confirmed physical failure "
        "probabilities produced."
    )


if __name__ == "__main__":
    main()
