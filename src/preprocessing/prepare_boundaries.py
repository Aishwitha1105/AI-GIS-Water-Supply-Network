
from pathlib import Path

import geopandas as gpd
import pandas as pd


# Project directory configuration
ROOT_DIR = Path(__file__).resolve().parents[2]

BOUNDARY_DIR = (
    ROOT_DIR / "data" / "raw" / "boundaries" / "nwic"
)

PROCESSED_DIR = ROOT_DIR / "data" / "processed"

PROCESSED_DIR.mkdir(parents=True, exist_ok=True)

EXPECTED_DISTRICTS = 33

EXPECTED_CODES = (
    {501, 507, 508, 509, 512, 513,
     514, 516, 518, 522, 720, 721}
    | set(range(680, 701))
)


def load_boundaries():
    """Load the original NWIC geographic dataset."""

    files = [
        path for path in BOUNDARY_DIR.rglob("*")
        if path.is_file()
        and path.name.lower() == "district_nwic.geojson"
    ]

    if len(files) != 1:
        raise ValueError(
            f"Expected one NWIC boundary file. Found: {files}"
        )

    print(f"Loading: {files[0].name}")

    gdf = gpd.read_file(files[0])

    print(f"Total Indian features: {len(gdf)}")
    print(f"Original CRS: {gdf.crs}")

    return gdf


def extract_telangana(gdf):
    """Extract Telangana district boundaries."""

    required_columns = {
        "state_name",
        "district",
        "dtcode",
        "stcode",
        "src_agency"
    }

    missing = required_columns - set(gdf.columns)

    if missing:
        raise ValueError(
            f"Required columns missing: {missing}"
        )

    mask = (
        gdf["state_name"]
        .astype(str)
        .str.strip()
        .str.casefold()
        .eq("telangana")
    )

    telangana = gdf.loc[mask].copy()

    telangana = telangana[
        [
            "dtcode",
            "district",
            "stcode",
            "state_name",
            "src_agency",
            "geometry"
        ]
    ]

    telangana = telangana.rename(
        columns={
            "dtcode": "district_code",
            "district": "district_name",
            "stcode": "state_code",
            "src_agency": "source_agency"
        }
    )

    telangana["district_code"] = (
        pd.to_numeric(
            telangana["district_code"],
            errors="raise"
        ).astype(int)
    )

    telangana["state_code"] = (
        pd.to_numeric(
            telangana["state_code"],
            errors="raise"
        ).astype(int)
    )

    telangana["district_name"] = (
        telangana["district_name"]
        .str.strip()
    )

    telangana = telangana.sort_values(
        "district_name"
    ).reset_index(drop=True)

    print(f"Telangana features: {len(telangana)}")

    return telangana


def validate_boundaries(gdf):
    """Validate district identifiers and geometry."""

    if len(gdf) != EXPECTED_DISTRICTS:
        raise ValueError(
            f"Expected 33 districts, found {len(gdf)}"
        )

    if gdf["district_code"].duplicated().any():
        raise ValueError("Duplicate district codes found.")

    if set(gdf["district_code"]) != EXPECTED_CODES:
        raise ValueError("Unexpected district code coverage.")

    if not gdf["state_code"].eq(36).all():
        raise ValueError("Unexpected state codes found.")

    if gdf["district_name"].isna().any():
        raise ValueError("Missing district names.")

    if gdf["district_name"].str.casefold().nunique() != 33:
        raise ValueError("District names are not unique.")

    if gdf.crs is None:
        raise ValueError("Coordinate reference system missing.")

    if gdf.geometry.isna().any():
        raise ValueError("Missing geometries found.")

    if gdf.geometry.is_empty.any():
        raise ValueError("Empty geometries found.")

    invalid_count = int(
        (~gdf.geometry.is_valid).sum()
    )

    print(f"Invalid geometries: {invalid_count}")

    if invalid_count > 0:

        print("Attempting geometry repair...")

        gdf = gdf.copy()

        gdf["geometry"] = gdf.geometry.make_valid()

    if not gdf.geometry.is_valid.all():
        raise ValueError("Geometry validation failed.")

    if gdf.geometry.is_empty.any():
        raise ValueError("Empty geometry after repair.")

    allowed_types = ["Polygon", "MultiPolygon"]

    if not gdf.geom_type.isin(allowed_types).all():
        raise ValueError("Unexpected geometry types.")

    print("District and geometry validation passed.")

    return gdf


def prepare_coordinates(gdf):
    """Calculate areas and representative coordinates."""

    # Equal-area projection for area calculations
    projected = gdf.to_crs(epsg=6933)

    gdf = gdf.copy()

    gdf["area_sq_km"] = (
        projected.geometry.area / 1_000_000
    ).round(2)

    # Generate points inside district polygons
    points = projected.geometry.representative_point()

    points = points.to_crs(epsg=4326)

    # Convert district polygons to latitude/longitude
    gdf = gdf.to_crs(epsg=4326)

    gdf["latitude"] = points.y.round(6)

    gdf["longitude"] = points.x.round(6)

    if not gdf.geometry.covers(points).all():
        raise ValueError(
            "Representative point outside district."
        )

    print(f"Converted CRS: {gdf.crs}")

    print(
        "Total calculated area:",
        round(gdf["area_sq_km"].sum(), 2),
        "sq km"
    )

    return gdf


def export_datasets(gdf):
    """Export processed geographic and tabular data."""

    geojson_path = (
        PROCESSED_DIR / "telangana_districts.geojson"
    )

    coordinates_path = (
        PROCESSED_DIR / "district_coordinates.csv"
    )

    gdf.to_file(
        geojson_path,
        driver="GeoJSON",
        index=False
    )

    coordinates = gdf[
        [
            "district_code",
            "district_name",
            "latitude",
            "longitude",
            "area_sq_km"
        ]
    ]

    coordinates.to_csv(
        coordinates_path,
        index=False
    )

    print("\nDistrict coordinate preview:")

    print(
        coordinates.head(10).to_string(index=False)
    )

    print("\nFiles generated:")
    print(geojson_path)
    print(coordinates_path)


def main():

    print("=" * 60)
    print("TELANGANA DISTRICT BOUNDARY PREPARATION")
    print("=" * 60)

    boundaries = load_boundaries()

    telangana = extract_telangana(boundaries)

    telangana = validate_boundaries(telangana)

    telangana = prepare_coordinates(telangana)

    export_datasets(telangana)

    print("\nBoundary preprocessing completed successfully.")


if __name__ == "__main__":
    main()
