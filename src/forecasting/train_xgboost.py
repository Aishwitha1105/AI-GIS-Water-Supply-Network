from pathlib import Path
import json

import numpy as np
import pandas as pd
import joblib

from xgboost import XGBRegressor

from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import OneHotEncoder
from sklearn.pipeline import Pipeline
from sklearn.metrics import (
    mean_absolute_error,
    mean_squared_error,
    r2_score
)


ROOT_DIR = Path(__file__).resolve().parents[2]

OUTPUT_DIR = (
    ROOT_DIR / "data" / "processed" / "forecasting"
)

MODEL_DIR = ROOT_DIR / "models" / "groundwater"

MODEL_DIR.mkdir(parents=True, exist_ok=True)

INPUT_FILE = (
    OUTPUT_DIR / "groundwater_model_monthly.csv"
)

TARGET = "groundwater_depth_m"

LAGS = [1, 2, 3, 6, 12]

NUMERIC_FEATURES = [
    "lag_1",
    "lag_2",
    "lag_3",
    "lag_6",
    "lag_12",
    "rolling_mean_3",
    "rolling_mean_6",
    "rolling_std_3",
    "month_sin",
    "month_cos"
]

CATEGORICAL_FEATURES = ["district_name"]

FEATURES = (
    NUMERIC_FEATURES + CATEGORICAL_FEATURES
)


def load_data():

    df = pd.read_csv(
        INPUT_FILE,
        parse_dates=["month"]
    )

    if df.duplicated(
        ["district_name", "month"]
    ).any():

        raise ValueError(
            "Duplicate district-month records found."
        )

    return df.sort_values(
        ["district_name", "month"]
    )


def create_features(df):

    # Complete the calendar for each district.
    # Missing groundwater measurements remain missing.

    calendar = pd.date_range(
        "2016-01-01",
        "2025-12-01",
        freq="MS"
    )

    index = pd.MultiIndex.from_product(
        [
            df["district_name"].unique(),
            calendar
        ],
        names=["district_name", "month"]
    )

    df = (
        df.set_index(["district_name", "month"])
        .reindex(index)
        .reset_index()
    )

    df = df.sort_values(
        ["district_name", "month"]
    ).reset_index(drop=True)

    grouped = df.groupby("district_name")[TARGET]

    for lag in LAGS:

        df[f"lag_{lag}"] = grouped.shift(lag)

    # Shift before calculating rolling statistics
    # to exclude the current month's target.

    df["rolling_mean_3"] = grouped.transform(
        lambda x: x.shift(1).rolling(3).mean()
    )

    df["rolling_mean_6"] = grouped.transform(
        lambda x: x.shift(1).rolling(6).mean()
    )

    df["rolling_std_3"] = grouped.transform(
        lambda x: x.shift(1).rolling(3).std()
    )

    month_number = df["month"].dt.month

    df["month_sin"] = np.sin(
        2 * np.pi * month_number / 12
    )

    df["month_cos"] = np.cos(
        2 * np.pi * month_number / 12
    )

    # Require actual observations and complete
    # historical features for fair comparison.

    df = df.dropna(
        subset=FEATURES + [TARGET]
    ).copy()

    return df


def split_data(df):

    train = df[
        df["month"].between(
            "2016-01-01",
            "2022-12-01"
        )
    ].copy()

    validation = df[
        df["month"].between(
            "2023-01-01",
            "2023-12-01"
        )
    ].copy()

    test = df[
        df["month"].between(
            "2024-01-01",
            "2025-12-01"
        )
    ].copy()

    if any(
        part.empty
        for part in [train, validation, test]
    ):

        raise ValueError(
            "One or more evaluation periods are empty."
        )

    print("\nDATA SPLIT")

    for name, part in [
        ("Training", train),
        ("Validation", validation),
        ("Testing", test)
    ]:

        print(
            name,
            "records:", len(part),
            "| From:", part["month"].min().date(),
            "| To:", part["month"].max().date()
        )

    return train, validation, test


def build_model(parameters):

    preprocessor = ColumnTransformer(
        transformers=[
            (
                "district",
                OneHotEncoder(
                    handle_unknown="ignore",
                    sparse_output=False
                ),
                CATEGORICAL_FEATURES
            ),
            (
                "numeric",
                "passthrough",
                NUMERIC_FEATURES
            )
        ]
    )

    regressor = XGBRegressor(
        objective="reg:squarederror",
        random_state=42,
        n_jobs=4,
        tree_method="hist",
        subsample=0.8,
        colsample_bytree=0.8,
        reg_lambda=1.0,
        **parameters
    )

    return Pipeline([
        ("preprocessor", preprocessor),
        ("regressor", regressor)
    ])


def select_model(train, validation):

    # Small validation-based parameter search.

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

    results = []

    print("\nHYPERPARAMETER SELECTION")

    for number, parameters in enumerate(
        configurations, start=1
    ):

        model = build_model(parameters)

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

        results.append({
            **parameters,
            "validation_mae_m": float(mae)
        })

        if mae < best_mae:

            best_mae = mae
            best_model = model
            best_parameters = parameters

    pd.DataFrame(results).to_csv(
        OUTPUT_DIR / "xgboost_tuning_results.csv",
        index=False
    )

    print("\nBest parameters:", best_parameters)
    print("Best validation MAE:", round(best_mae, 4))

    return best_model, best_parameters


def calculate_metrics(actual, predicted):

    return {
        "samples": len(actual),
        "mae_m": float(
            mean_absolute_error(actual, predicted)
        ),
        "rmse_m": float(
            np.sqrt(
                mean_squared_error(actual, predicted)
            )
        ),
        "r2": float(
            r2_score(actual, predicted)
        )
    }


def evaluate_model(model, data, period):

    predictions = data[
        ["district_name", "month", TARGET]
    ].copy()

    predictions["xgboost_prediction_m"] = (
        model.predict(data[FEATURES])
    )

    predictions["seasonal_prediction_m"] = (
        data["lag_12"].to_numpy()
    )

    predictions["persistence_prediction_m"] = (
        data["lag_1"].to_numpy()
    )

    predictions["period"] = period

    models = {
        "seasonal_naive": "seasonal_prediction_m",
        "persistence": "persistence_prediction_m",
        "xgboost_historical": "xgboost_prediction_m"
    }

    overall_results = []
    district_results = []

    for model_name, column in models.items():

        metrics = calculate_metrics(
            predictions[TARGET],
            predictions[column]
        )

        overall_results.append({
            "model": model_name,
            "period": period,
            **metrics
        })

        for district, group in predictions.groupby(
            "district_name"
        ):

            metrics = calculate_metrics(
                group[TARGET],
                group[column]
            )

            district_results.append({
                "district_name": district,
                "model": model_name,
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

    regressor = model.named_steps["regressor"]

    feature_names = (
        preprocessor.get_feature_names_out()
    )

    importance = pd.DataFrame({
        "feature": feature_names,
        "importance": regressor.feature_importances_
    }).sort_values(
        "importance",
        ascending=False
    )

    importance.to_csv(
        OUTPUT_DIR / "xgboost_feature_importance.csv",
        index=False
    )

    print("\nTOP 10 IMPORTANT FEATURES")

    print(
        importance.head(10)
        .round(4)
        .to_string(index=False)
    )


def main():

    print("=" * 60)
    print("XGBOOST GROUNDWATER FORECASTING")
    print("=" * 60)

    raw = load_data()

    features = create_features(raw)

    print("Original monthly records:", len(raw))
    print("Feature-ready records:", len(features))

    train, validation, test = split_data(features)

    model, best_parameters = select_model(
        train, validation
    )

    val_predictions, val_metrics, val_districts = (
        evaluate_model(
            model,
            validation,
            "validation"
        )
    )

    test_predictions, test_metrics, test_districts = (
        evaluate_model(
            model,
            test,
            "test"
        )
    )

    all_metrics = pd.concat(
        [val_metrics, test_metrics],
        ignore_index=True
    )

    all_metrics.to_csv(
        OUTPUT_DIR / "historical_model_comparison.csv",
        index=False
    )

    pd.concat(
        [val_predictions, test_predictions],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "xgboost_predictions.csv",
        index=False
    )

    pd.concat(
        [val_districts, test_districts],
        ignore_index=True
    ).to_csv(
        OUTPUT_DIR / "xgboost_district_metrics.csv",
        index=False
    )

    features.to_csv(
        OUTPUT_DIR / "groundwater_features.csv",
        index=False
    )

    save_feature_importance(model)

    model_path = (
        MODEL_DIR / "xgboost_historical.joblib"
    )

    joblib.dump(model, model_path)

    metadata = {
        "model": "XGBoost historical groundwater",
        "target": TARGET,
        "unit": "metres below ground level",
        "forecast_horizon_months": 1,
        "features": FEATURES,
        "parameters": best_parameters,
        "training_period": "2016-2022",
        "validation_period": "2023",
        "test_period": "2024-2025",
        "evaluation": "rolling one-month-ahead",
        "source": (
            "Telangana Ground Water Department / NWIC"
        )
    }

    with open(
        MODEL_DIR / "xgboost_metadata.json",
        "w",
        encoding="utf-8"
    ) as file:

        json.dump(metadata, file, indent=4)

    baseline_mae = test_metrics.loc[
        test_metrics["model"] == "seasonal_naive",
        "mae_m"
    ].iloc[0]

    xgboost_mae = test_metrics.loc[
        test_metrics["model"] == "xgboost_historical",
        "mae_m"
    ].iloc[0]

    improvement = (
        (baseline_mae - xgboost_mae)
        / baseline_mae * 100
        if baseline_mae > 0
        else np.nan
    )

    print(
        "\nMAE improvement over seasonal baseline:",
        round(improvement, 2),
        "%"
    )

    print("\nSaved model:", model_path)
    print("Results directory:", OUTPUT_DIR)
    print("XGBoost training completed.")


if __name__ == "__main__":
    main()