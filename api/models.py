from datetime import datetime, timezone

from sqlalchemy import Boolean, Column, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import relationship
from sqlalchemy.sql import expression

from database import Base


class Book(Base):
    __tablename__ = "books"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, nullable=False)
    author = Column(String, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    # Nullable at the column level only so the startup migration in main.py
    # can ALTER TABLE it onto a non-empty table without a NOT NULL default;
    # every row is backfilled by that migration and every new row gets an
    # explicit value from create_book(), so in practice this is never NULL.
    position = Column(Integer, nullable=True)

    posts = relationship("Post", back_populates="book")


class Post(Base):
    __tablename__ = "posts"

    id = Column(Integer, primary_key=True, index=True)
    book_id = Column(Integer, ForeignKey("books.id"), nullable=False)
    title = Column(String, nullable=False)
    description = Column(Text, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    # Scoped per book (position 0 exists once per book, not once globally).
    # Same nullable-for-migration rationale as Book.position above.
    position = Column(Integer, nullable=True)
    # Admin-curated flag backing the mobile Books-screen slider. NOT NULL with
    # a server default so the startup ALTER TABLE works on non-empty tables.
    is_highlighted = Column(Boolean, nullable=False, default=False, server_default=expression.false())

    book = relationship("Book", back_populates="posts")


class BookList(Base):
    """An admin-named shelf of books (e.g. "দেওয়ানি আইন") shown as its own
    section on the mobile Books screen. A book can sit in any number of
    lists; "সব আইনের বই" (all books) is not a row here — clients build it
    from `GET /api/books` directly.
    """

    __tablename__ = "book_lists"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))
    position = Column(Integer, nullable=False, default=0)

    items = relationship(
        "BookListItem",
        back_populates="book_list",
        cascade="all, delete-orphan",
        order_by="BookListItem.position",
    )


class BookListItem(Base):
    """Membership of one book in one list, with its order inside that list."""

    __tablename__ = "book_list_items"

    list_id = Column(Integer, ForeignKey("book_lists.id", ondelete="CASCADE"), primary_key=True)
    book_id = Column(Integer, ForeignKey("books.id", ondelete="CASCADE"), primary_key=True)
    position = Column(Integer, nullable=False, default=0)

    book_list = relationship("BookList", back_populates="items")
