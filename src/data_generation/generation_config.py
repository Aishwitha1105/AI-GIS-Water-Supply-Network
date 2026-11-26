"""Shared assumptions for independent synthetic operational data generation."""
from datetime import date
from pathlib import Path
import hashlib
import json
from src.network_generation import network_config as net

ROOT_DIR = net.ROOT_DIR
NETWORK_ID = net.NETWORK_ID
NETWORK_FILE = net.NETWORK_FILE
ZONES = net.ZONES
SOURCE_ZONES = net.SOURCE_ZONES
ZONE_CONNECTIONS = net.ZONE_CONNECTIONS
START_DATE = date(2016, 1, 1)
END_DATE = date(2025, 12, 31)
TRAIN_END = date(2022, 12, 31)
VALIDATION_END = date(2023, 12, 31)
TIME_ZONE = 'Asia/Kolkata'
MASTER_SEED = net.RANDOM_SEED
REFERENCE_LPD = 135.0  # design benchmark, not measured consumption
IS_SYNTHETIC = True
CLIMATE_FILE = ROOT_DIR / 'data/processed/climate/nasa_power_daily.csv'
# Reference district must be explicitly selected before demand generation.
CLIMATE_REFERENCE_DISTRICT = None
OUTPUT_ROOT = ROOT_DIR / 'data/simulated'
OUTPUT_DIRS = {name: OUTPUT_ROOT / name for name in (
    'asset_attributes', 'water_demand', 'source_availability',
    'failure_history', 'operational_events', 'sensor_monitoring',
    'maintenance', 'citizen_complaints')}
REQUIRED_PRESSURE_M = net.REQUIRED_PRESSURE_M
MINIMUM_PRESSURE_M = net.MINIMUM_PRESSURE_M
PRESSURE_EXPONENT = net.PRESSURE_EXPONENT
ROUTINE_HYDRAULIC_STEP_SECONDS = 300
VERIFICATION_STEP_SECONDS = 60

def seed_for(component):
    return int.from_bytes(hashlib.sha256(f'{MASTER_SEED}:{component}'.encode()).digest()[:4], 'big')

def split_for(day):
    if not START_DATE <= day <= END_DATE:
        raise ValueError('Date outside generation period')
    return 'train' if day <= TRAIN_END else 'validation' if day <= VALIDATION_END else 'test'

def validate_config():
    if not net.IS_SYNTHETIC or not NETWORK_FILE.is_file() or not CLIMATE_FILE.is_file():
        raise ValueError('Synthetic network or climate input missing')
    if not START_DATE <= TRAIN_END < VALIDATION_END < END_DATE:
        raise ValueError('Invalid chronological split')
    if set().union(*map(set, SOURCE_ZONES.values())) != set(ZONES):
        raise ValueError('Source assignments do not cover zones')
    if any(a == b or a not in ZONES or b not in ZONES for a,b in ZONE_CONNECTIONS):
        raise ValueError('Invalid zone connection')
    if any(z['population'] <= 0 for z in ZONES.values()):
        raise ValueError('Invalid population')
    days = (END_DATE - START_DATE).days + 1
    return {'network_id': NETWORK_ID, 'days': days, 'zones': len(ZONES),
            'hourly_zone_records': days * 24 * len(ZONES),
            'reference_demand_mld': sum(z['population'] for z in ZONES.values()) * REFERENCE_LPD / 1e6,
            'climate_reference_district': CLIMATE_REFERENCE_DISTRICT,
            'is_synthetic': True, 'real_world_validation': False}

if __name__ == '__main__':
    print(json.dumps(validate_config(), indent=2))
