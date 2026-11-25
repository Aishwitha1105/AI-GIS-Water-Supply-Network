from pathlib import Path

import geopandas as gpd
import pandas as pd


ROOT_DIR = Path(__file__).resolve().parents[2]

RAW_DIR = (
    ROOT_DIR / "data" / "raw"
    / "boundaries" / "geoboundaries"
)

PROCESSED_DIR = ROOT_DIR / "data" / "processed"

STATE_FILE = RAW_DIR / "india_adm1.geojson"

DISTRICT_FILE = RAW_DIR / "india_adm2.geojson"

GROUNDWATER_FILE = (
    PROCESSED_DIR / "forecasting"
    / "groundwater_model_monthly.csv"
)

OUTPUT_DIR = PROCESSED_DIR / "geoboundaries"

OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

AREA_CRS = "EPSG:6933"

MIN_OVERLAP = 90.0

REVIEW_OVERLAP = 10.0


def normalize_name(name):

    return "".join(
        character
        for character in str(name).casefold()
        if character.isalnum()
    )


def load_boundaries():

    states = gpd.read_file(STATE_FILE)

    districts = gpd.read_file(DISTRICT_FILE)

    if states.crs is None or districts.crs is None:

        raise ValueError(
            "Missing coordinate reference system."
        )

    telangana = states[
        states["shapeName"]
        .str.strip()
        .str.casefold()
        .eq("telangana")
    ].copy()

    if len(telangana) != 1:

        raise ValueError(
            "Expected exactly one Telangana feature."
        )

    for name, frame in [
        ("Telangana", telangana),
        ("Districts", districts)
    ]:

        if (
            frame.geometry.isna().any()
            or frame.is_empty.any()
            or not frame.is_valid.all()
        ):

            raise ValueError(
                f"Invalid or empty geometry: {name}"
            )

    return (
        telangana.to_crs(AREA_CRS),
        districts.to_crs(AREA_CRS)
    )


def calculate_overlap(state, districts):

    state_geometry = state.geometry.iloc[0]

    candidates = districts[
        districts.intersects(state_geometry)
    ].copy()

    candidates["district_area_sq_km"] = (
        candidates.geometry.area / 1e6
    )

    candidates["intersection_area_sq_km"] = (
        candidates.geometry
        .intersection(state_geometry)
        .area / 1e6
    )

    candidates["overlap_pct"] = (
        candidates["intersection_area_sq_km"]
        / candidates["district_area_sq_km"]
        * 100
    )

    candidates = candidates.sort_values(
        "overlap_pct",
        ascending=False
    )

    accepted = candidates[
        candidates["overlap_pct"] >= MIN_OVERLAP
    ].copy()

    review = candidates[
        (candidates["overlap_pct"] >= REVIEW_OVERLAP)
        & (candidates["overlap_pct"] < MIN_OVERLAP)
    ].copy()

    print("\nSPATIAL FILTERING RESULTS")

    print("Intersecting districts:", len(candidates))

    print("Accepted candidates:", len(accepted))

    print("Candidates requiring review:", len(review))

    print("\nACCEPTED DISTRICTS")

    print(
        accepted[
            ["shapeName", "overlap_pct"]
        ].round(4).to_string(index=False)
    )

    print("\nPARTIAL OVERLAP DISTRICTS")

    print(
        review[
            ["shapeName", "overlap_pct"]
        ].round(4).to_string(index=False)
    )

    candidates.drop(
        columns="geometry"
    ).to_csv(
        OUTPUT_DIR / "district_overlap_report.csv",
        index=False
    )

    return accepted


def match_groundwater_districts(districts):

    groundwater = pd.read_csv(
        GROUNDWATER_FILE
    )

    expected_names = sorted(
        groundwater["district_name"]
        .dropna()
        .unique()
    )

    name_lookup = {
        normalize_name(name): name
        for name in expected_names
    }

    aliases = {
        "bhadradri": "Bhadradri Kothagudem",
        "kothagudem": "Bhadradri Kothagudem",
        "jagtial": "Jagitial",
        "jangaon": "Jangoan",
        "bhupalpally": "Jayashankar Bhupalapally",
        "jayashankar": "Jayashankar Bhupalapally",
        "jayashankarbhupalpally":
            "Jayashankar Bhupalapally",
        "jogulamba": "Jogulamba Gadwal",
        "gadwal": "Jogulamba Gadwal",
        "komarambheem":
            "Kumuram Bheem Asifabad",
        "komarambheemasifabad":
            "Kumuram Bheem Asifabad",
        "kumurambheem":
            "Kumuram Bheem Asifabad",
        "hydrabad": "Hyderabad",
        "warangalr": "Warangal",
        "warangalu": "Hanumakonda",
        "yadadribhongiri": "Yadadri Bhuvanagiri",
        "medchal": "Medchal Malkajgiri",
        "medchalmalkajgiri": "Medchal Malkajgiri",
        "peddapally": "Peddapalli",
        "sircilla": "Rajanna Sircilla",
        "rajannasircilla": "Rajanna Sircilla",
        "yadadri": "Yadadri Bhuvanagiri",
        "yadadribhongir": "Yadadri Bhuvanagiri",
        "mahabubnagar": "Mahabubnagar",
        "mahbubnagar": "Mahabubnagar",
        "hanamkonda": "Hanumakonda",
        "warangalurban": "Hanumakonda",
        "warangalrural": "Warangal"
    }

    def match_name(name):

        key = normalize_name(name)

        return name_lookup.get(
            key,
            aliases.get(key)
        )

    districts["district_name"] = (
        districts["shapeName"].apply(match_name)
    )

    print("\nDISTRICT NAME MATCHING")

    print(
        districts[
            [
                "shapeName",
                "district_name",
                "overlap_pct"
            ]
        ].round(4).to_string(index=False)
    )

    matched = districts[
        districts["district_name"].isin(
            expected_names
        )
    ].copy()

    missing = sorted(
        set(expected_names)
        - set(matched["district_name"])
    )

    unmatched = districts[
        ~districts["district_name"].isin(
            expected_names
        )
    ]

    print("\nGroundwater districts:", len(expected_names))

    print(
        "Matched unique districts:",
        matched["district_name"].nunique()
    )

    print("\nUnmatched boundary names:")

    print(
        unmatched["shapeName"].tolist()
    )

    print("\nMissing groundwater districts:")

    print(missing)

    if matched["district_name"].duplicated().any():

        raise ValueError(
            "Multiple boundaries matched one district. "
            "Manual review required."
        )

    if matched.empty:

        raise ValueError(
            "No matching districts found."
        )

    return matched


def generate_outputs(districts):

    districts = districts.copy()

    points = (
        districts.geometry
        .representative_point()
    )

    if not districts.geometry.covers(points).all():

        raise ValueError(
            "Representative point outside district."
        )

    points = points.to_crs("EPSG:4326")

    districts["latitude"] = points.y.round(6)

    districts["longitude"] = points.x.round(6)

    districts["boundary_id"] = districts["shapeID"]

    districts["boundary_source"] = (
        "geoBoundaries / Pathways Data Pvt. Ltd."
        " / LG Directory"
    )

    districts["boundary_license"] = (
        "ODbL 1.0"
    )

    districts["boundary_reference_year"] = 2021

    districts["filter_boundary_source"] = (
        "geoBoundaries / DataMeet India community"
    )

    districts["filter_boundary_license"] = (
        "CC BY 2.5 India"
    )

    districts = districts.to_crs("EPSG:4326")

    districts = districts.sort_values(
        "district_name"
    )

    output_columns = [
        "boundary_id",
        "shapeName",
        "district_name",
        "district_area_sq_km",
        "overlap_pct",
        "latitude",
        "longitude",
        "boundary_source",
        "boundary_license",
        "boundary_reference_year",
        "filter_boundary_source",
        "filter_boundary_license",
        "geometry"
    ]

    districts = districts[output_columns]

    boundary_output = (
        OUTPUT_DIR / "telangana_districts.geojson"
    )

    coordinates_output = (
        OUTPUT_DIR / "district_coordinates.csv"
    )

    districts.to_file(
        boundary_output,
        driver="GeoJSON",
        index=False
    )

    coordinates = districts[
        [
            "boundary_id",
            "district_name",
            "latitude",
            "longitude"
        ]
    ]

    coordinates.to_csv(
        coordinates_output,
        index=False
    )

    print("\nFINAL OUTPUT")

    print("District count:", len(districts))

    print("CRS:", districts.crs)

    print(
        "Invalid geometries:",
        (~districts.is_valid).sum()
    )

    print(
        "Total district area (sq km):",
        round(
            districts["district_area_sq_km"].sum(),
            2
        )
    )

    print("\nREPRESENTATIVE COORDINATES")

    print(
        coordinates.to_string(index=False)
    )

    print("\nSaved boundaries:", boundary_output)

    print("Saved coordinates:", coordinates_output)


def main():

    print("=" * 60)

    print("GEObOUNDARIES TELANGANA PREPROCESSING")

    print("=" * 60)

    state, districts = load_boundaries()

    candidates = calculate_overlap(
        state, districts
    )

    matched = match_groundwater_districts(
        candidates
    )

    generate_outputs(matched)

    print("\nPreprocessing completed.")


if __name__ == "__main__":
    main()