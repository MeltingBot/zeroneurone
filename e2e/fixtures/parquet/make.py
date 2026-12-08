# Simulated referential of sites, written by pyarrow (Snappy, page index off): sites.parquet
# (24 000 rows, groups of 10 000: held whole) and sites-150k.parquet (150 000 rows, pyarrow's
# default groups: read again by batches at the import)
# uv run --with pyarrow==21.0.0 python e2e/fixtures/parquet/make.py
import datetime as dt
import pathlib
import pyarrow as pa
import pyarrow.parquet as pq

def sites(N: int) -> pa.Table:
    return pa.table({
        'id': [str(i + 1) for i in range(N)],
        'operateur': [ops[i % 4] for i in range(N)],
        'sup_id': [30000 + i // 4 for i in range(N)],
        'commune': [f'Commune {i // 20}' for i in range(N)],
        'lat': [45 + ((i // 4) % 300) / 100 for i in range(N)],
        'lng': [2 + ((i // 4) // 300) / 100 for i in range(N)],
        'mise_en_service': [dt.date(2010, 1, 1) + dt.timedelta(days=(i // 4) % 4000) for i in range(N)],
    })


ops = ['ORANGE', 'SFR', 'FREE MOBILE', 'BOUYGUES TELECOM']
here = pathlib.Path(__file__).parent
pq.write_table(sites(24_000), here / 'sites.parquet', row_group_size=10_000)
pq.write_table(sites(150_000), here / 'sites-150k.parquet')
