# Fichiers Parquet des tests, écrits par pyarrow (un autre outil que celui des tests) : données
# entièrement simulées. Régénérer : uv run --with pyarrow==21.0.0 tests/fixtures/parquet/make.py
import datetime as dt
import os
import pyarrow as pa
import pyarrow.parquet as pq

here = os.path.dirname(os.path.abspath(__file__))
n = 300
table = pa.table({
    "id": pa.array([f"r{i:04d}" for i in range(n)], pa.string()),
    "big": pa.array([2**60 + i if i % 2 else i for i in range(n)], pa.int64()),
    "x": pa.array([None if i % 7 == 0 else i / 4 for i in range(n)], pa.float64()),
    "at": pa.array([dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc) + dt.timedelta(minutes=i) for i in range(n)], pa.timestamp("us", tz="UTC")),
    "day": pa.array([dt.date(2026, 3, 1) + dt.timedelta(days=i % 30) for i in range(n)], pa.date32()),
    "tags": pa.array([[f"t{i % 3}", f"u{i % 5}"] for i in range(n)], pa.list_(pa.string())),
    "place": pa.array([{"lat": 45 + i / 1000, "lng": 2 + i / 1000} for i in range(n)], pa.struct([("lat", pa.float64()), ("lng", pa.float64())])),
    "raw": pa.array([bytes([i % 256, 1, 2]) for i in range(n)], pa.binary()),
})
for codec in ("zstd", "gzip"):
    pq.write_table(table, os.path.join(here, f"mixed-{codec}.parquet"), compression=codec, row_group_size=128)
pq.write_table(table.slice(0, 20), os.path.join(here, "brotli.parquet"), compression="brotli")
