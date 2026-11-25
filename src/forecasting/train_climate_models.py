from pathlib import Path
import json

import joblib
import numpy as np
import pandas as pd

from sklearn.compose import ColumnTransformer
from sklearn.preprocessing import OneHotEncoder
from sklearn.pipeline import Pipeline

from xgboost import XGBRegressor

import train_xgboost as historical


# --------------------------------------------------
# 1. Project configuration
# --------------------------------------------------

ROOT_DIR = Path(__file__).resolve().parents[2]

PROCESSED_DIR = ROOT_DIR / "data" / "processed"

CLIMATE_FILE = (
    PROCESSED_DIR
    / "climate"
    / "climate_monthly_features.csv"
)

ENSO_FILE = (
    PROCESSED_DIR / "enso_monthly.csv"
)

OUTPUT_DIR = (
    PROCESSED_DIR
    / "forecasting"
    / "climate_experiments"
)

MODEL_DIR = (
    ROOT_DIR
    / "models"
    / "groundwater"
    / "climate_experiments"
)

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
MODEL_DIR.mkdir(parents=True, exist_ok=True)

TARGET = historical.TARGET

BASE_FEATURES = historical.FEATURES.copy()

CATEGORICAL_FEATURES = ["district_name"]

ENSO_FEATURES = [
    "oni_lag_3m",
    "oni_lag_6m",
    "oni_lag_12m"
]

CLIMATE_FEATURES = [
    "temperature_mean_c_lag_1",
    "temperature_max_c_lag_1",
    "temperature_min_c_lag_1",
    "relative_humidity_pct_lag_1",
    "precipitation_total_mm_lag_1",
    "rainy_days_lag_1",
    "precipitation_lag_2",
    "precipitation_lag_3",
    "precipitation_lag_6",
    "precipitation_sum_3m",
    "precipitation_sum_6m",
    "precipitation_sum_12m",
    "temperature_mean_c_mean_3m",
    "relative_humidity_pct_mean_3m"
]

MODEL_CONFIGURATIONS = {
    "xgboost_historical": BASE_FEATURES,

    "xgboost_enso": (
        BASE_FEATURES + ENSO_FEATURES
    ),

    "xgboost_climate": (
        BASE_FEATURES + CLIMATE_FEATURES
    ),

    "xgboost_climate_enso": (
        BASE_FEATURES
        + CLIMATE_FEATURES
        + ENSO_FEATURES
    )
}

PARAMETER_GRID = [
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


# --------------------------------------------------
# 2. Integrate groundwater, climate and ENSO
# --------------------------------------------------

def load_integrated_data():

    groundwater = historical.create_features(
        historical.load_data()
    )

    climate = pd.read_csv(
        CLIMATE_FILE,
        parse_dates=["month"]
    )

    enso = pd.read_csv(
    ENSO_FILE,
    parse_dates=["date"]
)
    enso = enso[
    ["date"] + ENSO_FEATURES].copy()
    enso = enso.rename(
    columns={"date": "month"})
    if not enso.columns.is_unique:
        raise ValueError(
        "Duplicate ENSO column names detected."
        )

    print("\nDATASET INTEGRATION")

    print(
        "Groundwater feature rows:",
        len(groundwater)
    )

    print("Climate feature rows:", len(climate))

    print("ENSO rows:", len(enso))

    climate = climate[
        ["district_name", "month"]
        + CLIMATE_FEATURES
    ]

    enso = enso[
        ["month"] + ENSO_FEATURES
    ]

    if climate.duplicated(
        ["district_name", "month"]
    ).any():

        raise ValueError(
            "Duplicate climate district-month rows."
        )

    if enso["month"].duplicated().any():

        raise ValueError(
            "Duplicate ENSO months."
        )

    integrated = groundwater.merge(
        climate,
        on=["district_name", "month"],
        how="left",
        validate="one_to_one"
    )

    integrated = integrated.merge(
        enso,
        on="month",
        how="left",
        validate="many_to_one"
    )

    required_features = (
        BASE_FEATURES
        + CLIMATE_FEATURES
        + ENSO_FEATURES
    )

    print("\nMissing integrated feature values:")

    print(
        integrated[required_features]
        .isna().sum()
    )

    original_districts = set(
        integrated["district_name"]
    )

    original_rows = len(integrated)

    integrated = integrated.dropna(
        subset=required_features + [TARGET]
    ).copy()

    numeric_columns = [
        column
        for column in required_features + [TARGET]
        if column not in CATEGORICAL_FEATURES
    ]

    if not np.isfinite(
        integrated[numeric_columns].to_numpy()
    ).all():

        raise ValueError(
            "Non-finite model features detected."
        )

    integrated = integrated.sort_values(
        ["district_name", "month"]
    ).reset_index(drop=True)

    if integrated.empty:

        raise ValueError(
            "No complete integrated samples."
        )

    final_districts = set(
        integrated["district_name"]
    )

    print("\nINTEGRATED DATASET")

    print("Complete rows:", len(integrated))

    print(
        "Rows excluded:",
        original_rows - len(integrated)
    )

    print("Districts:", len(final_districts))

    print(
        "Excluded districts:",
        sorted(original_districts - final_districts)
    )

    print(
        "First month:",
        integrated["month"].min()
    )

    print(
        "Last month:",
        integrated["month"].max()
    )

    return integrated


# --------------------------------------------------
# 3. Construct an XGBoost pipeline
# --------------------------------------------------

def build_model(features, parameters):

    numeric_features = [
        feature
        for feature in features
        if feature not in CATEGORICAL_FEATURES
    ]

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
                numeric_features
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


# --------------------------------------------------
# 4. Select model using validation data only
# --------------------------------------------------

def select_model(
    model_name,
    features,
    train,
    validation
):

    best_model = None
    best_parameters = None
    best_mae = float("inf")

    tuning_results = []

    print("\n" + "=" * 60)
    print("TRAINING:", model_name)
    print("=" * 60)

    print("Input features:", len(features))

    for number, parameters in enumerate(
        PARAMETER_GRID,
        start=1
    ):

        model = build_model(
            features,
            parameters
        )

        model.fit(
            train[features],
            train[TARGET]
        )

        predictions = model.predict(
            validation[features]
        )

        metrics = historical.calculate_metrics(
            validation[TARGET],
            predictions
        )

        mae = metrics["mae_m"]

        tuning_results.append({
            "model": model_name,
            "configuration": number,
            **parameters,
            **metrics
        })

        print(
            f"Configuration {number}: "
            f"Validation MAE = {mae:.4f} m"
        )

        if mae < best_mae:

            best_mae = mae

            best_model = model

            best_parameters = parameters.copy()

    print("Selected parameters:", best_parameters)

    print(
        f"Best validation MAE: {best_mae:.4f} m"
    )

    return (
        best_model,
        best_parameters,
        tuning_results
    )


# --------------------------------------------------
# 5. Save feature importance
# --------------------------------------------------

def get_feature_importance(
    model_name,
    model
):

    feature_names = model.named_steps[
        "preprocessor"
    ].get_feature_names_out()

    importance = model.named_steps[
        "regressor"
    ].feature_importances_

    return pd.DataFrame({
        "model": model_name,
        "feature": feature_names,
        "importance": importance
    }).sort_values(
        "importance",
        ascending=False
    )


# --------------------------------------------------
# 6. Generate predictions
# --------------------------------------------------

def generate_predictions(
    models,
    validation,
    test
):

    outputs = []

    for period, dataset in [
        ("validation", validation),
        ("test", test)
    ]:

        predictions = dataset[
            ["district_name", "month", TARGET]
        ].copy()

        predictions["period"] = period

        predictions["seasonal_naive"] = (
            dataset["lag_12"].to_numpy()
        )

        predictions["persistence"] = (
            dataset["lag_1"].to_numpy()
        )

        for model_name, model in models.items():

            features = MODEL_CONFIGURATIONS[
                model_name
            ]

            predictions[model_name] = model.predict(
                dataset[features]
            )

        outputs.append(predictions)

    return pd.concat(
        outputs,
        ignore_index=True
    )


# --------------------------------------------------
# 7. Calculate overall and district metrics
# --------------------------------------------------

def evaluate_predictions(predictions):

    model_names = [
        "seasonal_naive",
        "persistence"
    ] + list(MODEL_CONFIGURATIONS)

    overall_results = []
    district_results = []

    for period, group in predictions.groupby(
        "period"
    ):

        for model_name in model_names:

            metrics = historical.calculate_metrics(
                group[TARGET],
                group[model_name]
            )

            overall_results.append({
                "model": model_name,
                "period": period,
                **metrics
            })

            for district, district_group in group.groupby(
                "district_name"
            ):

                district_metrics = (
                    historical.calculate_metrics(
                        district_group[TARGET],
                        district_group[model_name]
                    )
                )

                district_results.append({
                    "district_name": district,
                    "model": model_name,
                    "period": period,
                    **district_metrics
                })

    overall = pd.DataFrame(overall_results)

    district = pd.DataFrame(district_results)

    return overall, district


# --------------------------------------------------
# 8. Save model metadata
# --------------------------------------------------

def save_model(
    model_name,
    model,
    parameters,
    features,
    train,
    validation
):

    model_path = (
        MODEL_DIR / f"{model_name}.joblib"
    )

    joblib.dump(model, model_path)

    metadata = {
        "model": model_name,
        "target": TARGET,
        "target_unit": "metres below ground level",
        "forecast_horizon_months": 1,
        "features": features,
        "parameters": parameters,
        "random_state": 42,
        "training_samples": len(train),
        "validation_samples": len(validation),
        "training_start": str(
            train["month"].min().date()
        ),
        "training_end": str(
            train["month"].max().date()
        ),
        "districts": sorted(
            train["district_name"].unique().tolist()
        ),
        "selection_metric": "validation_mae_m",
        "evaluation_type": (
            "Retrospective rolling one-month-ahead"
        ),
        "climate_source": "NASA POWER",
        "enso_source": "NOAA CPC / PSL",
        "limitations": [
            "Climate observations are sampled "
            "gridded values, not district averages.",

            "Historical observations may have "
            "publication delays and revisions.",

            "Groundwater depth is not a direct "
            "measurement of available water volume."
        ]
    }

    metadata_path = (
        MODEL_DIR / f"{model_name}_metadata.json"
    )

    metadata_path.write_text(
        json.dumps(metadata, indent=4),
        encoding="utf-8"
    )


# --------------------------------------------------
# 9. Main execution
# --------------------------------------------------

def main():

    print("=" * 60)

    print("GROUNDWATER FORECASTING ABLATION STUDY")

    print("=" * 60)

    integrated = load_integrated_data()

    train, validation, test = historical.split_data(
        integrated
    )

    models = {}

    all_tuning_results = []

    all_importance = []

    for model_name, features in (
        MODEL_CONFIGURATIONS.items()
    ):

        model, parameters, tuning_results = (
            select_model(
                model_name,
                features,
                train,
                validation
            )
        )

        models[model_name] = model

        all_tuning_results.extend(
            tuning_results
        )

        all_importance.append(
            get_feature_importance(
                model_name,
                model
            )
        )

        save_model(
            model_name,
            model,
            parameters,
            features,
            train,
            validation
        )

    predictions = generate_predictions(
        models,
        validation,
        test
    )

    overall, district = evaluate_predictions(
        predictions
    )

    tuning = pd.DataFrame(
        all_tuning_results
    )

    importance = pd.concat(
        all_importance,
        ignore_index=True
    )

    integrated.to_csv(
        OUTPUT_DIR / "integrated_features.csv",
        index=False
    )

    predictions.to_csv(
        OUTPUT_DIR / "model_predictions.csv",
        index=False
    )

    overall.to_csv(
        OUTPUT_DIR / "model_comparison.csv",
        index=False
    )

    district.to_csv(
        OUTPUT_DIR / "district_metrics.csv",
        index=False
    )

    tuning.to_csv(
        OUTPUT_DIR / "tuning_results.csv",
        index=False
    )

    importance.to_csv(
        OUTPUT_DIR / "feature_importance.csv",
        index=False
    )

    print("\n" + "=" * 60)

    print("VALIDATION MODEL COMPARISON")

    print("=" * 60)

    validation_results = overall[
        overall["period"] == "validation"
    ].sort_values("mae_m")

    print(
        validation_results.round(4)
        .to_string(index=False)
    )

    print("\n" + "=" * 60)

    print("TEST MODEL COMPARISON")

    print("=" * 60)

    test_results = overall[
        overall["period"] == "test"
    ].sort_values("mae_m")

    print(
        test_results.round(4)
        .to_string(index=False)
    )

    print("\nTOP FEATURES BY MODEL")

    for model_name in MODEL_CONFIGURATIONS:

        print("\n", model_name)

        print(
            importance[
                importance["model"] == model_name
            ].head(10).round(4).to_string(index=False)
        )

    print("\nResults saved to:", OUTPUT_DIR)

    print("Models saved to:", MODEL_DIR)

    print("\nComparative forecasting completed.")


if __name__ == "__main__":

    main()