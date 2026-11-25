
from pathlib import Path

import pandas as pd
import geopandas as gpd


# Project directory configuration
ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = ROOT_DIR / "data" / "raw"

REPORT_DIR = ROOT_DIR / "data" / "processed" / "reports"

REPORT_DIR.mkdir(parents=True, exist_ok=True)

report = []


def log(message=""):
    """Display information and store it in the report."""
    message = str(message)
    print(message)
    report.append(message)


def inspect_csv(file_path):
    """Inspect the structure and quality of a CSV dataset."""

    try:
        df = pd.read_csv(file_path, low_memory=False)
    except UnicodeDecodeError:
        df = pd.read_csv(
            file_path,
            encoding="latin1",
            low_memory=False
        )

    log(f"Total rows: {len(df)}")
    log(f"Total columns: {len(df.columns)}")

    log("\nColumn names:")
    log(df.columns.tolist())

    log("\nData types:")
    log(df.dtypes.to_string())

    log("\nMissing values:")
    log(df.isna().sum().to_string())

    log(f"\nExact duplicate rows: {df.duplicated().sum()}")

    log("\nFirst 3 records:")
    log(df.head(3).to_string(index=False))


def inspect_spatial(file_path):
    """Inspect geographic datasets."""

    gdf = gpd.read_file(file_path)

    log(f"Total geographic features: {len(gdf)}")

    log(f"Coordinate reference system: {gdf.crs}")

    log("\nAvailable columns:")
    log(gdf.columns.tolist())

    log("\nGeometry types:")
    log(gdf.geom_type.value_counts().to_string())

    log(f"\nInvalid or missing geometries: "
        f"{(~gdf.geometry.is_valid).sum()}")

    attributes = gdf.drop(
        columns=[gdf.geometry.name]
    )

    log("\nFirst 3 attribute records:")
    log(attributes.head(3).to_string(index=False))

    log("\nPotential state and district columns:")

    for column in attributes.columns:

        column_name = column.lower()

        if any(word in column_name for word in
               ["state", "district", "dtname",
                "stname", "dist", "name"]):

            values = attributes[column].dropna()

            log(f"\nColumn: {column}")
            log(f"Unique values: {values.nunique()}")
            log(values.unique()[:40].tolist())


def inspect_excel(file_path):
    """Inspect Excel worksheets."""

    with pd.ExcelFile(file_path) as workbook:

        log(f"Worksheets: {workbook.sheet_names}")

        for sheet in workbook.sheet_names:

            df = pd.read_excel(workbook, sheet_name=sheet)

            log(f"\nSheet: {sheet}")
            log(f"Rows: {len(df)}")
            log(f"Columns: {df.columns.tolist()}")
            log(df.head(3).to_string(index=False))


def main():

    log("=" * 65)
    log("AI-GIS WATER NETWORK - RAW DATA INSPECTION")
    log("=" * 65)

    files = sorted(
        path for path in RAW_DIR.rglob("*")
        if path.is_file()
    )

    log(f"\nTotal raw files discovered: {len(files)}")

    for file_path in files:

        log("\n" + "=" * 65)
        log(f"FILE: {file_path.relative_to(ROOT_DIR)}")
        log("=" * 65)

        extension = file_path.suffix.lower()

        try:

            if extension == ".csv":
                inspect_csv(file_path)

            elif extension in [".geojson", ".json", ".shp", ".gpkg"]:
                inspect_spatial(file_path)

            elif extension == ".xlsx":
                inspect_excel(file_path)

            else:
                log("File registered; specialized parser required.")

        except Exception as error:

            log(f"Inspection error: {error}")

    report_path = REPORT_DIR / "dataset_inspection.txt"

    report_path.write_text(
        "\n".join(report),
        encoding="utf-8"
    )

    print("\nInspection completed.")
    print(f"Report saved to: {report_path}")


if __name__ == "__main__":
    main()
