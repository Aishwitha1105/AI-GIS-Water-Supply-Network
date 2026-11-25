from pathlib import Path
import json

import numpy as np
import pandas as pd
import joblib

from sklearn.metrics import mean_absolute_error

import train_xgboost as historical


ROOT_DIR = Path(__file__).resolve().parents[2]

PROCESSED_DIR = ROOT_DIR / "data" / "processed"

OUTPUT_DIR = PROCESSED_DIR / "forecasting"

MODEL_DIR = ROOT_DIR / "models" / "groundwater"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
MODEL_DIR.mkdir(parents=True, exist_ok=True)

ENSO_FEATURES = [
    "oni_lag_3m",
    "oni_lag_6m",
    "oni_lag_12m"
]

TARGET = historical.TARGET

BASE_FEATURES = historical.FEATURES.copy()

BASE_NUMERIC_FEATURES = (
    historical.NUMERIC_FEATURES.copy()
)

FEATURES = BASE_FEATURES + ENSO_FEATURES


def load_integrated_data():

    groundwater = historical.load_data()

    groundwater = historical.create_features(
        groundwater
    )

    enso = pd.read_csv(
        PROCESSED_DIR / "enso_monthly.csv",
        parse_dates=["date"]
    )

    enso = enso.rename(
        columns={"date": "forecast_month"}
    )

    enso = enso[
        ["forecast_month"] + ENSO_FEATURES
    ].copy()

    if enso["forecast_month"].duplicated().any():

        raise ValueError(
            "Duplicate ENSO calendar months found."
        )

    combined = groundwater.merge(
        enso,
        left_on="month",
        right_on="forecast_month",
        how="left",
        validate="many_to_one"
    )

    print(
        "Groundwater feature records:",
        len(groundwater)
    )

    print("\nMissing ENSO features:")

    print(
        combined[ENSO_FEATURES]
        .isna()
        .sum()
    )

    combined = combined.dropna(
        subset=FEATURES + [TARGET]
    ).copy()

    combined = combined.drop(
        columns=["forecast_month"]
    )

    print(
        "\nIntegrated records:",
        len(combined)
    )

    return combined


def build_enso_model(parameters):

    # Reuse the historical model builder
    # with additional numeric features.

    original_numeric = historical.NUMERIC_FEATURES

    try:

        historical.NUMERIC_FEATURES = (
            BASE_NUMERIC_FEATURES
            + ENSO_FEATURES
        )

        model = historical.build_model(
            parameters
        )

    finally:

        historical.NUMERIC_FEATURES = (
            original_numeric
        )

    return model


def select_enso_model(train, validation):

    configurations = [
        {
            "n_estimators": 200,
            "max_depth": 3,
            "learning_rate": 0.05
        },
        {
            "n_estimators": 300,
            "max_depth": 4,
            "learning_rate": 0.05
        },
        {
            "n_estimators": 300,
            "max_depth": 5,
            "learning_rate": 0.03
        },
        {
            "n_estimators": 500,
            "max_depth": 3,
            "learning_rate": 0.03
        }
    ]

    best_model = None
    best_parameters = None
    best_mae = float("inf")

    tuning_results = []

    print("\nENSO MODEL PARAMETER SELECTION")

    for number, parameters in enumerate(
        configurations, start=1
    ):

        model = build_enso_model(parameters)

        model.fit(
            train[FEATURES],
            train[TARGET]
        )

        prediction = model.predict(
            validation[FEATURES]
        )

        mae = mean_absolute_error(
            validation[TARGET],
            prediction
        )

        print(
            f"Configuration {number}: "
            f"Validation MAE = {mae:.4f} m"
        )

        tuning_results.append({
            **parameters,
            "validation_mae_m": float(mae)
        })

        if mae < best_mae:

            best_mae = mae
            best_model = model
            best_parameters = parameters

    pd.DataFrame(tuning_results).to_csv(
        OUTPUT_DIR / "enso_tuning_results.csv",
        index=False
    )

    print("\nBest parameters:", best_parameters)

    print(
        "Best validation MAE:",
        round(best_mae, 4)
    )

    return best_model, best_parameters


def evaluate_models(
    enso_model,
    historical_model,
    data,
    period
):

    predictions = data[
        ["district_name", "month", TARGET]
    ].copy()

    predictions["seasonal_prediction_m"] = (
        data["lag_12"].to_numpy()
    )

    predictions["persistence_prediction_m"] = (
        data["lag_1"].to_numpy()
    )

    predictions["historical_prediction_m"] = (
        historical_model.predict(
            data[BASE_FEATURES]
        )
    )

    predictions["enso_prediction_m"] = (
        enso_model.predict(
            data[FEATURES]
        )
    )

    predictions["period"] = period

    model_columns = {
        "seasonal_naive":
            "seasonal_prediction_m",

        "persistence":
            "persistence_prediction_m",

        "xgboost_historical":
            "historical_prediction_m",

        "xgboost_enso":
            "enso_prediction_m"
    }

    overall_results = []
    district_results = []

    for name, column in model_columns.items():

        metrics = historical.calculate_metrics(
            predictions[TARGET],
            predictions[column]
        )

        overall_results.append({
            "model": name,
            "period": period,
            **metrics
        })

        for district, group in predictions.groupby(
            "district_name"
        ):

            metrics = historical.calculate_metrics(
                group[TARGET],
                group[column]
            )

            district_results.append({
                "district_name": district,
                "model": name,
                "period": period,
                **metrics
            })

    overall = pd.DataFrame(overall_results)

    print(f"\n{period.upper()} RESULTS")

    print(
        overall.round(4).to_string(index=False)
    )

    return (
        predictions,
        overall,
        pd.DataFrame(district_results)
    )


def save_feature_importance(model):

    preprocessor = model.named_steps[
        "preprocessor"
    ]

    regressor = model.named_steps[
        "regressor"
    ]

    importance = pd.DataFrame({
        "feature":
            preprocessor.get_feature_names_out(),

        "importance":
            regressor.feature_importances_
    }).sort_values(
        "importance",
        ascending=False
    )

    importance.to_csv(
        OUTPUT_DIR / "enso_feature_importance.csv",
        index=False
    )

    print("\nTOP 10 IMPORTANT FEATURES")

    print(
        importance.head(10)
        .round(4)
        .to_string(index=False)
    )

    print("\nENSO FEATURE IMPORTANCE")

    print(
        importance[
            importance["feature"].str.contains(
                "oni_lag"
            )
        ].round(4).to_string(index=False)
    )


def main():

    print("=" * 60)

    print("ENSO-AWARE XGBOOST FORECASTING")

    print("=" * 60)

    data = load_integrated_data()

    train, validation, test = (
        historical.split_data(data)
    )

    historical_model = joblib.load(
        MODEL_DIR / "xgboost_historical.joblib"
    )

    enso_model, parameters = select_enso_model(
        train, validation
    )

    val_predictions, val_metrics, val_districts = (
        evaluate_models(
            enso_model,
            historical_model,
            validation,
            "validation"
        )
    )

    test_predictions, test_metrics, test_districts = (
        evaluate_models(
            enso_model,
            historical_model,
            test,
            "test"
        )
    )

    pd.concat(
        [val_metrics, test_metrics],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "enso_model_comparison.csv",
        index=False
    )

    pd.concat(
        [val_predictions, test_predictions],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "enso_predictions.csv",
        index=False
    )

    pd.concat(
        [val_districts, test_districts],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "enso_district_metrics.csv",
        index=False
    )

    data.to_csv(
        OUTPUT_DIR / "groundwater_enso_features.csv",
        index=False
    )

    save_feature_importance(enso_model)

    model_path = (
        MODEL_DIR / "xgboost_enso.joblib"
    )

    joblib.dump(
        enso_model,
        model_path
    )

    metadata = {
        "model": "ENSO-aware XGBoost",
        "target": TARGET,
        "unit": "metres below ground level",
        "forecast_horizon_months": 1,
        "features": FEATURES,
        "enso_features": ENSO_FEATURES,
        "parameters": parameters,
        "training_period": "2016-2022",
        "validation_period": "2023",
        "test_period": "2024-2025",
        "evaluation": "rolling one-month-ahead",
        "enso_source": "NOAA CPC / PSL",
        "enso_source_url": (
            "https://psl.noaa.gov/data/"
            "correlation/oni.data"
        ),
        "groundwater_source": (
            "Telangana Ground Water Department / NWIC"
        ),
        "limitation": (
            "Retrospective ONI values may differ "
            "from original publication-time values."
        )
    }

    with open(
        MODEL_DIR / "xgboost_enso_metadata.json",
        "w",
        encoding="utf-8"
    ) as file:

        json.dump(
            metadata,
            file,
            indent=4
        )

    historical_mae = test_metrics.loc[
        test_metrics["model"] == "xgboost_historical",
        "mae_m"
    ].iloc[0]

    enso_mae = test_metrics.loc[
        test_metrics["model"] == "xgboost_enso",
        "mae_m"
    ].iloc[0]

    improvement = (
        (historical_mae - enso_mae)
        / historical_mae * 100
        if historical_mae > 0
        else np.nan
    )

    print(
        "\nMAE improvement over historical XGBoost:",
        round(improvement, 2),
        "%"
    )

    print("\nSaved model:", model_path)

    print("Results directory:", OUTPUT_DIR)

    print("ENSO-aware training completed.")


if __name__ == "__main__":
    main()