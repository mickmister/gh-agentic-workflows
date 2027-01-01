# Explicit legacy cache library

`project_cache.py` is the existing bounded input-keyed cache library, extracted
from `.github/scripts/project-cache.py`. It is not a new Python service, runtime
fallback, scheduler, or conditional execution-record authority. The Actions CLI
remains at `.github/scripts/project-cache.py`; library consumers import this owner
directly. The library uses Python's standard library and the existing AWS CLI
provider transport. Archive, expansion, file-count, extraction, credential,
content-addressing and readback rules remain unchanged.

Retirement requires a separately reviewed TypeScript replacement demonstrating
behavioral parity for safe extraction, input changes, unavailable/corrupt objects,
credential isolation, readback and concurrent replaceable manifests. Ordinary
object writes here must never be used as execution-record CAS.
