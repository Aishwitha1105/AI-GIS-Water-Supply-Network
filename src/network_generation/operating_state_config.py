
"""Configuration for synthetic hydraulic operating states."""

from dataclasses import dataclass, field
import math


SOURCE_IDS = ("S1", "S2", "S3")
ZONE_IDS = ("A", "B", "C", "D", "E")
TANK_IDS = tuple(f"T_{z}" for z in ZONE_IDS)


@dataclass
class OperatingState:

    scenario_id: str
    date: str

    timestep_seconds: int = 60

    demand_multipliers: dict = field(
        default_factory=dict
    )

    source_budget_multipliers: dict = field(
        default_factory=dict
    )

    source_capacity_limits_lps: dict = field(
        default_factory=dict
    )

    pump_speeds: dict = field(
        default_factory=dict
    )

    unavailable_sources: tuple = ()

    initial_storage_fractions: dict = field(
        default_factory=dict
    )

    closed_pipes: tuple = ()

    blockage_fractions: dict = field(
        default_factory=dict
    )

    leakage_coefficients: dict = field(
        default_factory=dict
    )

    include_historical_failures: bool = True

    is_synthetic: bool = field(
        default=True, init=False
    )

    real_world_validation: bool = field(
        default=False, init=False
    )

    def validate(self):

        from datetime import date

        date.fromisoformat(self.date)

        if not self.scenario_id:
            raise ValueError("Missing scenario ID")

        if self.timestep_seconds not in (15,30, 60, 300):
            raise ValueError("Unsupported timestep")

        def check(mapping, allowed, low, high=None):

            for key, value in mapping.items():

                if allowed is not None and key not in allowed:
                    raise ValueError(f"Unknown asset: {key}")

                if (
                    isinstance(value, bool)
                    or not isinstance(value, (int, float))
                    or not math.isfinite(value)
                    or value < low
                    or (high is not None and value > high)
                ):
                    raise ValueError(
                        f"Invalid value for {key}: {value}"
                    )

        check(self.demand_multipliers, ZONE_IDS, 0)

        check(
            self.source_budget_multipliers,
            SOURCE_IDS, 0
        )

        check(
            self.source_capacity_limits_lps,
            SOURCE_IDS, 0
        )

        check(self.pump_speeds, SOURCE_IDS, 0, 1)

        check(
            self.initial_storage_fractions,
            TANK_IDS, 0, 1
        )

        check(self.blockage_fractions, None, 0, 1)

        check(self.leakage_coefficients, None, 0)

        if not set(self.unavailable_sources).issubset(
            SOURCE_IDS
        ):
            raise ValueError("Unknown unavailable source")

        if any(
            v == 1 for v in self.blockage_fractions.values()
        ):
            raise ValueError(
                "Represent complete blockage using closed_pipes"
            )

        if set(self.closed_pipes) & set(self.blockage_fractions):
            raise ValueError(
                "Conflicting closure and blockage"
            )

        return True
