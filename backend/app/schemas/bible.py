from pydantic import BaseModel, ConfigDict


class BookOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    code: str
    position: int
    testament: str
    name_te: str
    name_en: str
    chapter_count: int
    available_chapters: list[int]


class VerseOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    number: int
    text: str


class ChapterOut(BaseModel):
    book_code: str
    book_name_te: str
    number: int
    verse_count: int
    previous: int | None
    next: int | None
    verses: list[VerseOut]
