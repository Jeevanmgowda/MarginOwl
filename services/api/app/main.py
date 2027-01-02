import logging

from fastapi import FastAPI
from sqlalchemy import text

from app import (
    admin,
    card_images,
    card_import,
    concepts,
    extension,
    mastery,
    misconceptions,
    papers,
    passages,
    planner,
    quizzes,
    reasoning,
    replay,
    routes,
    study,
    suggestions,
    tutor,
)
from app.auth import Db

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
# Request URLs of outgoing calls are noise at best and leak identifiers at worst.
for name in ("httpx", "httpx2"):
    logging.getLogger(name).setLevel(logging.WARNING)

app = FastAPI(
    title="MarginOwl API",
    version="0.1.0",
    openapi_url="/api/v1/openapi.json",
    docs_url="/api/v1/docs",
    generate_unique_id_function=lambda route: route.name,
)
app.include_router(admin.router, prefix="/api/v1")
app.include_router(study.router, prefix="/api/v1")
app.include_router(routes.router, prefix="/api/v1")
app.include_router(tutor.router, prefix="/api/v1")
app.include_router(card_images.router, prefix="/api/v1")
app.include_router(card_import.router, prefix="/api/v1")
app.include_router(suggestions.router, prefix="/api/v1")
app.include_router(quizzes.router, prefix="/api/v1")
app.include_router(mastery.router, prefix="/api/v1")
app.include_router(concepts.router, prefix="/api/v1")
app.include_router(misconceptions.router, prefix="/api/v1")
app.include_router(reasoning.router, prefix="/api/v1")
app.include_router(replay.router, prefix="/api/v1")
app.include_router(planner.router, prefix="/api/v1")
app.include_router(extension.router, prefix="/api/v1")
app.include_router(passages.router, prefix="/api/v1")
app.include_router(papers.router, prefix="/api/v1")


@app.get("/health", tags=["health"])
def health(db: Db) -> dict[str, str]:
    db.execute(text("select 1"))
    return {"status": "ok"}
