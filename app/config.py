from functools import lru_cache

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    ee_project_id: str | None = Field(default=None, alias="EE_PROJECT_ID")
    satellite_provider: str = Field(default="gee", alias="SATELLITE_PROVIDER")  # "gee" or "stac"
    # On networks that advertise IPv6 but cannot use it, Python waits ~21 s per new connection before
    # falling back to IPv4. Prefer IPv4 for the STAC/Planetary Computer requests (set false to disable).
    stac_prefer_ipv4: bool = Field(default=True, alias="STAC_PREFER_IPV4")
    propelauth_auth_url: str | None = Field(default=None, alias="PROPELAUTH_AUTH_URL")
    propelauth_api_key: str | None = Field(default=None, alias="PROPELAUTH_API_KEY")
    open_meteo_archive_url: str = Field(
        default="https://archive-api.open-meteo.com/v1/archive",
        alias="OPEN_METEO_ARCHIVE_URL",
    )
    open_meteo_forecast_url: str = Field(
        default="https://api.open-meteo.com/v1/forecast",
        alias="OPEN_METEO_FORECAST_URL",
    )
    database_uri: str | None = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_URI", "DB_URI", "POSTGRES_URI"),
    )
    database_read_uri: str | None = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_READ_URI", "READ_DATABASE_URI"),
    )
    database_write_uri: str | None = Field(
        default=None,
        validation_alias=AliasChoices("DATABASE_WRITE_URI", "WRITE_DATABASE_URI"),
    )

    # --- Radar soil moisture (RSM), Sentinel-1 RTC on Planetary Computer ---------------------------
    rsm_reference_months: int = Field(default=24, alias="RSM_REFERENCE_MONTHS")
    rsm_min_spread_db: float = Field(default=1.0, alias="RSM_MIN_SPREAD_DB")
    rsm_cache_days: int = Field(default=30, alias="RSM_CACHE_DAYS")
    # RSM is flagged low confidence above this NDVI (a dense canopy hides the soil signal).
    rsm_canopy_ndvi_limit: float = Field(default=0.6, alias="RSM_CANOPY_NDVI_LIMIT")

    # --- Picture layers (RGB, enhanced RGB, DEM) -----------------------------------------------------
    layer_margin_m: int = Field(default=150, alias="LAYER_MARGIN_M")
    etci_low_percentile: float = Field(default=2.0, alias="ETCI_LOW_PERCENTILE")
    etci_high_percentile: float = Field(default=98.0, alias="ETCI_HIGH_PERCENTILE")

    # --- Terrain (Copernicus DEM 30 m) ------------------------------------------------------------------
    # Below this field area per-cell terrain numbers are not given (30 m pixels cannot describe it).
    terrain_min_field_ha: float = Field(default=1.0, alias="TERRAIN_MIN_FIELD_HA")
    terrain_context_m: int = Field(default=1000, alias="TERRAIN_CONTEXT_M")
    terrain_ring_m: int = Field(default=300, alias="TERRAIN_RING_M")

    # --- Weather forecast ------------------------------------------------------------------------------------
    forecast_days: int = Field(default=7, alias="FORECAST_DAYS")
    forecast_past_days: int = Field(default=5, alias="FORECAST_PAST_DAYS")
    # Advice values live in a data file so they can be changed without a code release.
    forecast_rules_file: str = Field(default="app/data/forecast_rules.json", alias="FORECAST_RULES_FILE")

    # --- NDVI history and anomaly ---------------------------------------------------------------------------
    history_years: int = Field(default=3, alias="HISTORY_YEARS")
    history_min_years: int = Field(default=3, alias="HISTORY_MIN_YEARS")
    history_window_days: int = Field(default=15, alias="HISTORY_WINDOW_DAYS")
    history_min_obs_per_window: int = Field(default=2, alias="HISTORY_MIN_OBS_PER_WINDOW")
    # How often the worker looks for new passes and queued builds (seconds).
    history_worker_interval_s: int = Field(default=3600, alias="HISTORY_WORKER_INTERVAL_S")

    # --- Crop-type classification -----------------------------------------------------------------------
    # Served from the field-level XGBoost artifact in app/ml/artifacts/crop_type/<version>/.
    crop_type_enabled: bool = Field(default=True, alias="CROP_TYPE_ENABLED")
    crop_type_model_dir: str = Field(
        default="app/ml/artifacts/crop_type/v1", alias="CROP_TYPE_MODEL_DIR"
    )
    # Where the model input is built from: "gee" for now (the model was trained on Earth Engine
    # features); "stac" is the production target and is not implemented yet.
    crop_type_source: str = Field(default="gee", alias="CROP_TYPE_SOURCE")
    crop_type_gee_project: str | None = Field(default=None, alias="CROP_TYPE_GEE_PROJECT")
    crop_type_cache_dir: str = Field(default="data/crop_type_cache", alias="CROP_TYPE_CACHE_DIR")
    # Predictions below this confidence carry a warning note in the response.
    crop_type_min_confidence: float = Field(default=0.5, alias="CROP_TYPE_MIN_CONFIDENCE")

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
