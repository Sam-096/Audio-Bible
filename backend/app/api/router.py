from fastapi import APIRouter

from app.api import voice
from app.api.routes import audio, bible

api_router = APIRouter()
api_router.include_router(bible.router)
api_router.include_router(audio.router)
api_router.include_router(voice.router)
