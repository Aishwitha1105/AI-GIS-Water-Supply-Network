
"""Build V2 allocation views using evidence-aware monitoring; no control actions."""
from pathlib import Path
import json
import hashlib
import pandas as pd
import numpy as np

ROOT = Path(__file__).resolve().parents[2]

MONITORING_RUN = (
    "sensor_anomaly_v2/"
    "reference_4401_20261130_203617_499242/"
    "cost_sensitive_20261130_210638_111489/"
    "integrated_monitoring_v2"
)


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def main():
    p = ROOT / "data/processed"
    monitoring = p / MONITORING_RUN
    out = p / "allocation_application_v2"

    require(not out.exists(), "Output already exists; preserve previous results")

    z = pd.read_csv(
        p / "integrated_zone_shortages/zone_shortage_storage.csv"
    )

    r = pd.read_csv(
        p / "integrated_redistribution/recipient_recommendations.csv"
    ).rename(columns={"receiver": "zone_id"})

    c = pd.read_csv(
        p / "integrated_redistribution/candidate_pairs.csv"
    ).rename(columns={"receiver": "zone_id"})

    m = pd.read_csv(monitoring / "zone_monitoring_status.csv")

    ms = json.loads(
        (monitoring / "summary.json").read_text(encoding="utf-8")
    )

    b = pd.read_csv(
        p / "integrated_water_balance/daily_system_balance.csv"
    )

    f = pd.read_csv(
        p / "integrated_water_balance/zone_forecast_demand.csv"
    )

    catalogue = json.loads(
        (p / "integrated_redistribution/verified_strategy_catalogue.json")
        .read_text(encoding="utf-8")
    )

    keys = ["scenario_id", "zone_id"]

    # Validate input coverage and provenance.
    for d, n in [
        (z, 155), (r, 63), (c, 9),
        (m, 14400), (b, 1096), (f, 5480)
    ]:
        require(
            len(d) == n and d.is_synthetic.eq(True).all(),
            "Coverage/provenance mismatch"
        )

        if "physical_control_executed" in d:
            require(
                d.physical_control_executed.eq(False).all(),
                "Control flag mismatch"
            )

    require(ms["is_synthetic"] is True, "Monitoring provenance")
    require(ms["real_world_validation"] is False, "Validation flag")
    require(ms["production_approved"] is False, "Approval flag")
    require(ms["physical_control_executed"] is False, "Control flag")
    require(ms["threshold_m"] == 25, "Pressure threshold mismatch")

    require(
        m.production_approved.eq(False).all(),
        "Monitoring approval mismatch"
    )

    require(
        not z.duplicated(keys).any()
        and not r.duplicated(keys).any(),
        "Duplicate zone keys"
    )

    require(
        not c.duplicated(keys + ["donor", "connection_id"]).any(),
        "Duplicate candidate"
    )

    require(
        r.verified_transfer.eq(False).all()
        and c.verified_transfer.eq(False).all()
        and c.transferable_volume_m3.isna().all(),
        "Unverified transfer invariant"
    )

    # Preserve original hydraulic shortage decisions.
    a = z.merge(
        r[keys + ["unmet_m3", "direct_candidate_count", "decision"]],
        on=keys,
        how="left",
        validate="one_to_one",
        suffixes=("", "_recipient")
    )

    hit = a.unmet_m3.gt(1)

    require(
        hit.equals(a.decision.notna()) and hit.sum() == 63,
        "Recipient mismatch"
    )

    require(
        np.allclose(
            a.loc[hit, "unmet_m3"],
            a.loc[hit, "unmet_m3_recipient"]
        ),
        "Unmet volume mismatch"
    )

    a = a.drop(columns="unmet_m3_recipient")

    a["direct_candidate_count"] = (
        a.direct_candidate_count.fillna(0).astype(int)
    )

    counts = c.groupby(keys).size().rename("actual_count").reset_index()

    a = a.merge(
        counts, on=keys, how="left", validate="one_to_one"
    )

    require(
        a.direct_candidate_count.eq(a.actual_count.fillna(0)).all()
        and a.direct_candidate_count.sum() == 9,
        "Candidate reconciliation"
    )

    a = a.drop(columns="actual_count")
    a["decision"] = a.decision.fillna("NO_MEANINGFUL_SHORTAGE")

    # Validate V2 monitoring evidence.
    m["timestamp_ist"] = pd.to_datetime(
        m.timestamp_ist, utc=True, errors="raise"
    ).dt.tz_convert("Asia/Kolkata")

    require(
        not m.duplicated(keys + ["timestamp_ist"]).any(),
        "Duplicate monitoring samples"
    )

    count_columns = [
        "sensor_count",
        "available_count",
        "unavailable_count",
        "sensor_alert_count",
        "observed_low_count",
        "screened_low_count",
        "uncertain_low_count"
    ]

    for col in count_columns:
        require(
            m[col].notna().all()
            and m[col].between(0, 25).all()
            and m[col].mod(1).eq(0).all(),
            "Invalid monitoring count: " + col
        )

    require(m.sensor_count.eq(25).all(), "Sensor coverage")

    require(
        m.available_count.add(m.unavailable_count)
        .eq(m.sensor_count).all(),
        "Availability accounting"
    )

    require(
        m.observed_low_count.eq(
            m.screened_low_count + m.uncertain_low_count
        ).all(),
        "Low pressure accounting"
    )

    require(
        m.observed_low_count.le(m.available_count).all()
        and m.unavailable_count.le(m.sensor_alert_count).all()
        and m.uncertain_low_count.le(m.sensor_alert_count).all(),
        "Inconsistent monitoring evidence"
    )

    require(
        m.human_review_required.eq(
            m.sensor_alert_count.gt(0) | m.observed_low_count.gt(0)
        ).all(),
        "Review flag mismatch"
    )

    for _, group in m.groupby(keys):
        ts = group.timestamp_ist.sort_values()

        require(
            len(ts) == 288
            and ts.diff().dropna().eq(pd.Timedelta(minutes=5)).all(),
            "Monitoring timeline mismatch"
        )

    g = m.groupby(keys, as_index=False).agg(
        monitoring_intervals=("timestamp_ist", "size"),
        pressure_sensor_samples=("sensor_count", "sum"),
        observed_low_samples=("observed_low_count", "sum"),
        screened_low_samples=("screened_low_count", "sum"),
        uncertain_low_samples=("uncertain_low_count", "sum"),
        unavailable_pressure_samples=("unavailable_count", "sum"),
        pressure_sensor_alert_samples=("sensor_alert_count", "sum"),
        monitoring_review_required=("human_review_required", "max")
    )

    require(
        len(g) == 50
        and g.monitoring_intervals.eq(288).all()
        and g.pressure_sensor_samples.eq(7200).all(),
        "Monitoring coverage mismatch"
    )

    require(
        len(g.merge(z[keys], on=keys)) == 50,
        "Monitoring scenario mismatch"
    )

    for col in [
        "observed_low_samples",
        "screened_low_samples",
        "uncertain_low_samples",
        "unavailable_pressure_samples"
    ]:
        require(
            int(g[col].sum()) == ms[col],
            "Monitoring summary mismatch: " + col
        )

    # Missing monitoring remains null, never zero.
    a = a.merge(g, on=keys, how="left", validate="one_to_one")

    a["monitoring_available"] = a.monitoring_intervals.notna()

    for col in [
        "monitoring_intervals",
        "pressure_sensor_samples",
        "observed_low_samples",
        "screened_low_samples",
        "uncertain_low_samples",
        "unavailable_pressure_samples",
        "pressure_sensor_alert_samples"
    ]:
        a[col] = a[col].astype("Int64")

    a["monitoring_review_required"] = (
        a.monitoring_review_required.astype("boolean")
    )

    a["monitoring_version"] = "V2"
    a["monitoring_run"] = MONITORING_RUN

    a.loc[
        ~a.monitoring_available,
        ["monitoring_version", "monitoring_run"]
    ] = None

    a["monitoring_reliability_established"] = False
    a["human_approval_required"] = True
    a["daily_transfer_verified"] = False
    a["production_approved"] = False
    a["real_world_validation"] = False
    a["physical_control_executed"] = False
    a["assessment_mode"] = "RETROSPECTIVE_SIMULATION_REPLAY"

    a["recommended_action"] = a.decision.map({
        "NO_MEANINGFUL_SHORTAGE":
            "Continue monitoring; review sensor and pressure evidence separately",
        "ENGINEERING_FEASIBILITY_REVIEW":
            "Assess candidate tie integrity and hydraulic feasibility; do not reopen automatically",
        "NO_DIRECT_CANDIDATE_IDENTIFIED":
            "Review source and pump recovery or alternative supply options"
    })

    require(
        a.recommended_action.notna().all(),
        "Unknown decision"
    )

    a["monitoring_action"] = np.select(
        [
            ~a.monitoring_available,
            a.monitoring_review_required.fillna(False).to_numpy(dtype=bool)
        ],
        [
            "Monitoring evidence unavailable; do not infer normal conditions",
            "Review sensor alerts and pressure indications; verify measurements"
        ],
        default="Continue monitoring; measurement reliability not established"
    )

    require(
        b.date.is_unique
        and not f.duplicated(["date", "zone_id"]).any(),
        "Forecast keys"
    )

    require(
        f.groupby("date").zone_id.nunique().eq(5).all(),
        "Forecast zone coverage"
    )

    require(
        len(catalogue) == 5
        and sum(x["verified_donor_transfer"] for x in catalogue) == 2
        and all(
            not x["applicable_to_daily_replay"]
            and not x["physical_control_executed"]
            and x["human_approval_required"]
            and x["is_synthetic"]
            for x in catalogue
        ),
        "Catalogue scope mismatch"
    )

    require(
        len(a) == 155
        and a.monitoring_available.sum() == 50
        and (~a.monitoring_available).sum() == 105,
        "Final coverage mismatch"
    )

    require(
        a.loc[
            ~a.monitoring_available, "observed_low_samples"
        ].isna().all(),
        "Missing evidence was not preserved"
    )

    summary = dict(
        allocation_version="V2",
        monitoring_version="V2",
        monitoring_run=MONITORING_RUN,
        monitoring_source_sha256=hashlib.sha256(
            (monitoring / "zone_monitoring_status.csv").read_bytes()
        ).hexdigest(),
        zone_assessments=len(a),
        monitoring_joined=int(a.monitoring_available.sum()),
        monitoring_not_available=int((~a.monitoring_available).sum()),
        decisions=a.decision.value_counts().to_dict(),
        candidate_pairs=len(c),
        daily_resource_days=len(b),
        zone_forecasts=len(f),
        observed_low_samples=int(g.observed_low_samples.sum()),
        screened_low_samples=int(g.screened_low_samples.sum()),
        uncertain_low_samples=int(g.uncertain_low_samples.sum()),
        unavailable_pressure_samples=int(
            g.unavailable_pressure_samples.sum()
        ),
        verified_catalogue_strategies=2,
        daily_verified_transfers=0,
        independent_fault_realization_tested=ms[
            "independent_fault_realization_tested"
        ],
        is_synthetic=True,
        real_world_validation=False,
        production_approved=False,
        human_approval_required=True,
        physical_control_executed=False,
        notes=(
            "V2 monitoring evidence does not change hydraulic shortage "
            "or transfer decisions. Screened readings are not trusted "
            "measurements. Missing monitoring remains null. "
            "Catalogue strategies are scenario-specific."
        )
    )

    # Write only after input validation succeeds.
    out.mkdir(parents=True, exist_ok=False)

    a.to_csv(out / "zone_decision_support.csv", index=False)

    c.rename(columns={"zone_id": "receiver"}).to_csv(
        out / "transfer_candidates.csv", index=False
    )

    b.assign(
        assessment_mode="CONDITIONAL_SOURCE_BUDGET_SCREENING"
    ).to_csv(out / "daily_resource_assessment.csv", index=False)

    f.to_csv(out / "zone_demand_forecasts.csv", index=False)

    (out / "strategy_catalogue.json").write_text(
        json.dumps(catalogue, indent=2), encoding="utf-8"
    )

    (out / "summary.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )

    print(json.dumps(summary, indent=2))
    print("PASS:", out)


if __name__ == "__main__":
    main()
